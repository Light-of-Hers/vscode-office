/**
 * 列表项折叠（Obsidian 风格）。
 *
 * 设计要点：**不向 li 插入任何子元素**。
 *
 * Vditor 在编辑过程中会大量拷贝 `li.innerHTML`（`fixBrowserBehavior.ts` 的
 * `fixList` 等近十处），任何真实子元素都会被带进新节点并最终写进 Markdown。
 * 因此这里改用：
 *   - 箭头：CSS 伪元素（`_list.less` 的 `.vditor-list-fold` 相关规则）
 *   - 状态：li 自身的 `data-vditor-folded` 属性（属性不参与 innerHTML 拷贝）
 *   - 点击：在编辑器上按坐标命中判断箭头区域
 */

export const FOLDED_ATTRIBUTE = "data-vditor-folded";

/** 箭头几何（与 _list.less 中 ::before 的定位和 border-width 保持一致） */
const ARROW_WIDTH_EM = 0.6;   // border-left + border-right
const ARROW_HEIGHT_EM = 0.34; // border-top（展开态）
const ARROW_LEFT_EM = 0.442;  // left: calc(-1 * var(--list-indent) + 0.442em)
const ARROW_TOP_EM = 0.718;   // top: 0.718em
/** 命中区域容差（px），让箭头更容易点到 */
const HIT_SLOP = 4;

/** 提取 li 的直接子列表（UL/OL），没有则返回 undefined。 */
const directChildList = (liElement: HTMLElement): HTMLElement | undefined => {
    for (let i = 0; i < liElement.children.length; i++) {
        const child = liElement.children[i] as HTMLElement;
        if (child.tagName === "UL" || child.tagName === "OL") {
            return child;
        }
    }
    return undefined;
};

/** 是否含子列表（即是否可折叠）。 */
export const isFoldable = (liElement: HTMLElement): boolean => !!directChildList(liElement);

/** li 是否处于折叠状态。 */
export const isFolded = (liElement: HTMLElement): boolean =>
    liElement.getAttribute(FOLDED_ATTRIBUTE) === "true";

/** 设置 li 的折叠状态。只影响该 li 的直接子列表，嵌套层级各自独立。 */
export const setFolded = (liElement: HTMLElement, folded: boolean) => {
    if (!isFoldable(liElement)) {
        return;
    }
    liElement.setAttribute(FOLDED_ATTRIBUTE, folded ? "true" : "false");
};

export const toggleFold = (liElement: HTMLElement): boolean => {
    if (!isFoldable(liElement)) {
        return false;
    }
    setFolded(liElement, !isFolded(liElement));
    return true;
};

/**
 * 箭头相对 li 左边缘的位置（px）。
 *
 * 与 `_list.less` 中 `.vditor-list-fold::before` 的定位保持一致：
 * `left: calc(-1 * var(--list-indent) + 0.05em)`，宽度 `1.2em`。
 */
const arrowRect = (liElement: HTMLElement): { left: number; right: number; top: number; bottom: number } | null => {
    const styles = getComputedStyle(liElement);
    const fontSize = parseFloat(styles.fontSize) || 16;

    // --list-indent 以 em 为单位（.vditor-reset 定义为 1.625em），需换算成 px
    const rawIndent = styles.getPropertyValue("--list-indent").trim();
    let indentPx = 1.625 * fontSize;
    const indentMatch = /^([\d.]+)em$/.exec(rawIndent);
    if (indentMatch) {
        indentPx = parseFloat(indentMatch[1]) * fontSize;
    } else if (/^[\d.]+px$/.test(rawIndent)) {
        indentPx = parseFloat(rawIndent);
    }

    const rect = liElement.getBoundingClientRect();
    // ::before 以 li 的 padding box 定位；left 为 -list-indent + 0.05em
    const left = rect.left - indentPx + ARROW_LEFT_EM * fontSize;
    const top = rect.top + ARROW_TOP_EM * fontSize;

    return {
        left,
        right: left + ARROW_WIDTH_EM * fontSize,
        top,
        bottom: top + ARROW_HEIGHT_EM * fontSize,
    };
};

/** 命中测试：坐标是否落在某个 li 的折叠箭头上。 */
export const hitTestArrow = (
    root: HTMLElement | undefined | null,
    clientX: number,
    clientY: number,
): HTMLElement | undefined => {
    if (!root) {
        return undefined;
    }
    const candidates = root.querySelectorAll<HTMLElement>(`li[data-foldable="true"]`);
    for (let i = 0; i < candidates.length; i++) {
        const li = candidates[i];
        const box = arrowRect(li);
        if (!box) {
            continue;
        }
        if (
            clientX >= box.left - HIT_SLOP && clientX <= box.right + HIT_SLOP &&
            clientY >= box.top - HIT_SLOP && clientY <= box.bottom + HIT_SLOP
        ) {
            return li;
        }
    }
    return undefined;
};

/**
 * 标记所有可折叠的 li，供 CSS 显示箭头。
 * 折叠状态由 li 自身的属性承载，不插入任何子元素。
 */
const listenerAttached = new WeakSet<HTMLElement>();

const ensureClickListener = (root: HTMLElement) => {
    if (listenerAttached.has(root)) {
        return;
    }
    listenerAttached.add(root);
    // 捕获阶段拦截，先于 Vditor 自身的 mousedown 处理
    root.addEventListener(
        "mousedown",
        (event: MouseEvent) => {
            const li = hitTestArrow(root, event.clientX, event.clientY);
            if (li) {
                event.preventDefault();
                event.stopPropagation();
                toggleFold(li);
            }
        },
        true,
    );
};

export const markFoldableItems = (root: HTMLElement | undefined | null) => {
    if (!root) {
        return;
    }
    ensureClickListener(root);
    root.querySelectorAll("li").forEach((node) => {
        const li = node as HTMLElement;
        if (directChildList(li)) {
            li.setAttribute("data-foldable", "true");
        } else {
            li.removeAttribute("data-foldable");
        }
    });
};

/** 找到光标所在的 li 元素。 */
export const getCursorListItem = (vditor: IVditor): HTMLElement | undefined => {
    const mode = vditor[vditor.currentMode];
    if (!mode || !mode.element) {
        return undefined;
    }
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) {
        return undefined;
    }
    let node: Node | null = selection.getRangeAt(0).startContainer;
    if (!node) {
        return undefined;
    }
    if (node.nodeType === Node.TEXT_NODE) {
        node = node.parentElement;
    }
    const element = node as HTMLElement;
    return element.closest ? (element.closest("li") as HTMLElement) : undefined;
};

/** 折叠/展开光标所在的列表项。 */
export const toggleFoldAtCursor = (vditor: IVditor): boolean => {
    const liElement = getCursorListItem(vditor);
    if (!liElement) {
        return false;
    }
    return toggleFold(liElement);
};

/**
 * 判断是否为「折叠/展开列表项」快捷键：Ctrl+Shift+/（macOS 为 ⌘⇧/）。
 *
 * 不用 matchHotKey("⇧⌘/")：该函数比较 event.key，而按下 Shift 后 `/` 键的
 * event.key 在多数键盘布局上是 `?`，导致匹配失败。这里用 event.code
 * （物理键位，不受修饰键影响）。
 */
export const isFoldHotkey = (event: KeyboardEvent): boolean => {
    if (event.altKey || !event.shiftKey || event.code !== "Slash") {
        return false;
    }
    const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
    return isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
};
