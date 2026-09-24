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
export const restoreCaretAnchor = (vditor: IVditor, anchor: CaretAnchor | undefined) => {
    if (!anchor) {
        return;
    }
    const mode = vditor.currentMode;
    const editorElement = vditor[mode]?.element as HTMLElement | undefined;
    if (!editorElement) {
        return;
    }

    const selection = window.getSelection();
    if (selection && selection.rangeCount > 0) {
        const container = selection.getRangeAt(0).startContainer;
        const inEditor = container === editorElement || editorElement.contains(container);
        // 光标在编辑器内、且落在有效内容块中：说明 Vditor 自己恢复成功了，不干预。
        // 反之（不在编辑器内，或落在编辑器根/边界占位上）按锚点纠正。
        if (inEditor && isCaretInContentBlock(editorElement, container)) {
            return;
        }
    }

    const blocks = collectBlocks(editorElement);
    if (blocks.length === 0) {
        return;
    }

    // 优先按序号定位，序号越界或文本不符时按文本内容兜底
    let block = blocks[Math.min(anchor.blockIndex, blocks.length - 1)];
    if (anchor.text && !(block.textContent || "").startsWith(anchor.text.slice(0, 20))) {
        const matched = blocks.find((candidate) =>
            (candidate.textContent || "").startsWith(anchor.text.slice(0, 20)));
        if (matched) {
            block = matched;
        }
    }
    // 捕获时位于块末尾的，恢复到恢复后内容的末尾：
    // 删除内容后块的文本会变短甚至为空，旧的 offset 无法代表用户的原位置。
    const offset = anchor.atBlockEnd ? (block.textContent || "").length : anchor.offset;
    placeCaret(block, offset);
};
