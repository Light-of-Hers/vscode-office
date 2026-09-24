import {setSelectionFocus} from "./selection";

/**
 * undo/redo 后的光标锚点恢复。
 *
 * Vditor 的 undo 通过把快照 HTML 整体写回 `element.innerHTML` 来还原文档，
 * 光标依赖快照中的 `<wbr>` 标记定位（见 `setRangeByWbr`）。但当快照里没有
 * `<wbr>`（例如 backspace 触发了列表结构变化，diff 补丁丢失了光标标记）时，
 * `renderDiff` 会走兜底分支：
 *
 *     range.setEndBefore(element);
 *     range.collapse(false);
 *
 * 这会把光标放到编辑器元素**之外**的父节点上——表现就是"光标飘走"。
 *
 * 这里的做法：在替换 DOM 前记录光标所在的块及其内部字符偏移，替换后若发现
 * 光标不在编辑器内（即走了兜底分支），按锚点重新定位。Vditor 自身恢复成功时
 * 不做任何干预。
 */

export interface CaretAnchor {
    /** 块在编辑器内的序号（按块级元素顺序） */
    blockIndex: number;
    /** 光标相对块起始的字符偏移 */
    offset: number;
    /** 捕获时块的纯文本内容，用于序号失效时兜底匹配 */
    text: string;
    /**
     * 捕获时光标是否位于块末尾。
     *
     * 典型场景：删除段落内最后一个字符后按 Ctrl+Z。此时块的文本已被删空
     * （offset 必然为 0），而 undo 会把内容恢复回来——若直接沿用 offset 0，
     * 光标会停在恢复后内容的**开头**，与用户预期（原位置在末尾）不符。
     */
    atBlockEnd: boolean;
}

/** 参与锚点的块级选择器（按文档顺序） */
const BLOCK_SELECTOR = "li, p, h1, h2, h3, h4, h5, h6, blockquote, pre";

/**
 * 收集"稳定块"：文本非空的块。
 *
 * 空段落（例如删除段内内容后残留的）在不同时刻数量会变化，用它在全部块中的绝对
 * 序号定位容易错位；只对非空块计数更稳定。
 */
const collectStableBlocks = (editorElement: HTMLElement): HTMLElement[] =>
    collectBlocks(editorElement).filter((block) => (block.textContent || "").trim().length > 0);

/** 光标所处的"内容块"：光标落在这些元素内才算位置有效 */
const CONTENT_BLOCK_SELECTOR = "li, p, h1, h2, h3, h4, h5, h6, blockquote, td, th";

/** 收集编辑器内所有块级元素，按文档顺序。 */
const collectBlocks = (editorElement: HTMLElement): HTMLElement[] =>
    Array.from(editorElement.querySelectorAll<HTMLElement>(BLOCK_SELECTOR));

/** 找到光标所在的块级元素。 */
const findCaretBlock = (editorElement: HTMLElement): HTMLElement | undefined => {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) {
        return undefined;
    }
    let node: Node | null = selection.getRangeAt(0).startContainer;
    if (!node || !editorElement.contains(node)) {
        return undefined;
    }
    const element = node.nodeType === Node.TEXT_NODE ? node.parentElement : (node as HTMLElement);
    if (!element) {
        return undefined;
    }
    // 取最内层匹配的块（li 优先于其祖先 ul）
    const closest = element.closest<HTMLElement>(BLOCK_SELECTOR);
    return closest && editorElement.contains(closest) ? closest : undefined;
};

/** 统计 range 起点之前的纯文本长度（相对给定块的起始处）。 */
const textOffsetWithin = (block: HTMLElement, node: Node, offset: number): number => {
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    let count = 0;
    let current: Node | null = walker.nextNode();
    while (current) {
        if (current === node) {
            return count + offset;
        }
        count += (current.textContent || "").length;
        current = walker.nextNode();
    }
    // node 不是文本节点（例如直接落在元素上）：累计其之前的文本
    return count;
};

/**
 * 光标是否落在一个有效的内容块内。
 *
 * Vditor 恢复失败时会把光标留在编辑器根元素（`pre.vditor-reset`）或边界占位
 * `span.vditor-editor-boundary` 的文本节点上——这些位置不在任何块级元素内，
 * 视觉上表现为光标"飘"到文档的某个角落。
 */
const isCaretInContentBlock = (editorElement: HTMLElement, container: Node): boolean => {
    if (container === editorElement) {
        return false;
    }
    const element = container.nodeType === Node.TEXT_NODE
        ? container.parentElement
        : (container as HTMLElement);
    if (!element) {
        return false;
    }
    const block = element.closest<HTMLElement>(CONTENT_BLOCK_SELECTOR);
    return !!block && block !== editorElement && editorElement.contains(block);
};

/** 记录光标锚点。光标不在编辑器内时返回 undefined。 */
export const captureCaretAnchor = (vditor: IVditor): CaretAnchor | undefined => {
    const mode = vditor.currentMode;
    const editorElement = vditor[mode]?.element as HTMLElement | undefined;
    if (!editorElement) {
        return undefined;
    }
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) {
        return undefined;
    }
    const range = selection.getRangeAt(0);
    const block = findCaretBlock(editorElement);
    if (!block) {
        return undefined;
    }
    const blocks = collectBlocks(editorElement);
    const blockIndex = blocks.indexOf(block);
    if (blockIndex < 0) {
        return undefined;
    }
    const offset = textOffsetWithin(block, range.startContainer, range.startOffset);
    const blockTextLength = (block.textContent || "").length;
    return {
        blockIndex,
        offset,
        // offset 已到（或超出）块末尾即视为末尾位置
        atBlockEnd: offset >= blockTextLength,
        text: (block.textContent || "").slice(0, 80),
    };
};

/** 把光标放到指定块的指定字符偏移处。 */
const placeCaret = (block: HTMLElement, offset: number): boolean => {
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    let remaining = Math.max(0, offset);
    let node: Node | null = walker.nextNode();
    let last: Node | null = null;
    while (node) {
        const length = (node.textContent || "").length;
        if (remaining <= length) {
            const range = document.createRange();
            range.setStart(node, remaining);
            range.collapse(true);
            setSelectionFocus(range);
            return true;
        }
        remaining -= length;
        last = node;
        node = walker.nextNode();
    }
    // 偏移超出文本长度：落到块末尾
    const range = document.createRange();
    if (last) {
        range.setStart(last, (last.textContent || "").length);
    } else {
        range.setStart(block, 0);
    }
    range.collapse(true);
    setSelectionFocus(range);
    return true;
};

/**
 * 按锚点恢复光标。
 *
 * 只在光标不在编辑器内时（Vditor 兜底分支的后果）才干预，避免覆盖 Vditor
 * 自身基于 `<wbr>` 的正确恢复。
 */
export const restoreCaretAnchor = (
    vditor: IVditor,
    anchor: CaretAnchor | undefined,
    options?: { force?: boolean },
) => {
    if (!anchor) {
        return;
    }
    const mode = vditor.currentMode;
    const editorElement = vditor[mode]?.element as HTMLElement | undefined;
    if (!editorElement) {
        return;
    }

    // force=true（锚点来自编辑前记录）时无条件按锚点定位：
    // Vditor 自身可能把光标恢复到"有效内容块"里的错误位置（例如删 a 后 undo 落到 b 之后），
    // 此时上面的有效性判断无法识别。编辑前锚点才是 undo 应回到的权威位置。
    if (!options?.force) {
        const selection = window.getSelection();
        if (selection && selection.rangeCount > 0) {
            const container = selection.getRangeAt(0).startContainer;
            const inEditor = container === editorElement || editorElement.contains(container);
            // 光标在编辑器内、且落在有效内容块中：认为 Vditor 恢复成功，不干预。
            // 反之（不在编辑器内，或落在编辑器根/边界占位上）按锚点纠正。
            if (inEditor && isCaretInContentBlock(editorElement, container)) {
                return;
            }
        }
    }

    const blocks = collectBlocks(editorElement);
    if (blocks.length === 0) {
        return;
    }

    // 定位目标块：**文本匹配优先**。
    // 编辑前后 DOM 结构可能变化（空段落增减、边界节点插入），用序号定位会错位——
    // 这正是"删 a 后 undo 光标跑到 b"的成因。文本内容不受结构变化影响。
    const normalized = anchor.text.trim();
    let block: HTMLElement | undefined;
    if (normalized) {
        block = blocks.find((candidate) => (candidate.textContent || "").trim() === normalized)
            ?? blocks.find((candidate) => (candidate.textContent || "").trim()
                .startsWith(normalized.slice(0, 20)));
    }
    if (!block) {
        // 无文本可匹配（如锚点捕获时块已空）：退回序号
        block = blocks[Math.min(Math.max(anchor.blockIndex, 0), blocks.length - 1)];
    }
    // 捕获时位于块末尾的，恢复到恢复后内容的末尾：
    // 删除内容后块的文本会变短甚至为空，旧的 offset 无法代表用户的原位置。
    const offset = anchor.atBlockEnd ? (block.textContent || "").length : anchor.offset;
    placeCaret(block, offset);
};

/**
 * 编辑操作**发生前**记录的光标锚点。
 *
 * 为什么不在 undo 时捕获：undo 发生在编辑之后，此时 DOM 已被修改——删除段落内
 * 最后一个字符后，块文本已清空，捕获到的锚点 text 为空串、offset 为 0，信息量
 * 不足以还原用户的原位置（这正是光标跑到内容开头的原因）。
 *
 * 在 keydown（编辑键）时捕获，拿到的是「编辑前」的位置——也正是 undo 应该回到的
 * 位置。取用一次后清除，后续 undo 退回按当前光标捕获。
 */
const rememberedAnchors = new WeakMap<IVditor, CaretAnchor>();

/** 在编辑键的 keydown 阶段调用，记录编辑前光标位置。 */
export const rememberCaretAnchor = (vditor: IVditor) => {
    const anchor = captureCaretAnchor(vditor);
    if (anchor) {
        rememberedAnchors.set(vditor, anchor);
    }
};

/** 取出并清除编辑前记录的锚点。 */
export const takeRememberedAnchor = (vditor: IVditor): CaretAnchor | undefined => {
    const anchor = rememberedAnchors.get(vditor);
    if (anchor) {
        rememberedAnchors.delete(vditor);
    }
    return anchor;
};
