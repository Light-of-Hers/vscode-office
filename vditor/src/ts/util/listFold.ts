import { getEditorRange } from "./selection";
import { hasClosestByMatchTag } from "./hasClosest";

/**
 * 列表项折叠（Obsidian 风格）。
 *
 * Vditor 渲染出的列表是嵌套的 `<ul>/<li>`，这里给「含有子列表的 li」注入一个折叠按钮，
 * 并在状态变化时切换子列表的展开/收起。
 *
 * 折叠状态只存在于当前 DOM（`data-vditor-folded` 属性），不写入 Markdown 源文。
 * Vditor 重绘列表时会重建 DOM，因此每次重绘后都要重新注入按钮（见 afterRenderEvent）。
 */

export const FOLD_BUTTON_CLASS = "vditor-list-fold";
export const FOLDED_ATTRIBUTE = "data-vditor-folded";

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

/** li 是否处于折叠状态。 */
export const isFolded = (liElement: HTMLElement): boolean =>
    liElement.getAttribute(FOLDED_ATTRIBUTE) === "true";

/** 设置 li 的折叠状态。只会影响该 li 的直接子列表，嵌套层级各自独立。 */
export const setFolded = (liElement: HTMLElement, folded: boolean) => {
    const childList = directChildList(liElement);
    if (!childList) {
        return;
    }
    liElement.setAttribute(FOLDED_ATTRIBUTE, folded ? "true" : "false");
    const button = liElement.querySelector(`:scope > .${FOLD_BUTTON_CLASS}`) as HTMLElement;
    if (button) {
        button.setAttribute("aria-expanded", folded ? "false" : "true");
        button.title = folded ? "展开" : "折叠";
        button.innerHTML = folded ? FOLD_ARROW_COLLAPSED : FOLD_ARROW_EXPANDED;
    }
};

export const toggleFold = (liElement: HTMLElement) => {
    if (!directChildList(liElement)) {
        return false;
    }
    setFolded(liElement, !isFolded(liElement));
    return true;
};

const FOLD_ARROW_EXPANDED =
    '<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">' +
    '<path fill="currentColor" d="M4 6l4 4 4-4z"/></svg>';
const FOLD_ARROW_COLLAPSED =
    '<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">' +
    '<path fill="currentColor" d="M6 4l4 4-4 4z"/></svg>';

/** 给单个 li 注入折叠按钮（若其含子列表且尚未注入）。 */
const ensureFoldButton = (liElement: HTMLElement) => {
    if (!directChildList(liElement)) {
        return;
    }
    if (liElement.querySelector(`:scope > .${FOLD_BUTTON_CLASS}`)) {
        return;
    }
    const button = document.createElement("span");
    button.className = FOLD_BUTTON_CLASS;
    button.setAttribute("contenteditable", "false");
    button.setAttribute("role", "button");
    button.setAttribute("aria-expanded", isFolded(liElement) ? "false" : "true");
    button.title = isFolded(liElement) ? "展开" : "折叠";
    button.innerHTML = isFolded(liElement) ? FOLD_ARROW_COLLAPSED : FOLD_ARROW_EXPANDED;
    // 用 mousedown 而非 click：避免 Vditor 先处理焦点/选区导致按钮位置跳动
    button.addEventListener("mousedown", (event) => {
        event.preventDefault();
        event.stopPropagation();
        toggleFold(liElement);
    });
    liElement.insertBefore(button, liElement.firstChild);
};

/**
 * 为容器内所有含子列表的 li 注入折叠按钮。
 * 应在每次 Vditor 重绘列表后调用。
 */
export const renderListFoldButtons = (root: HTMLElement | undefined | null) => {
    if (!root) {
        return;
    }
    root.querySelectorAll("li").forEach((li) => ensureFoldButton(li as HTMLElement));
};

/** 找到光标所在的 li 元素。 */
export const getCursorListItem = (vditor: IVditor): HTMLElement | undefined => {
    if (!vditor[vditor.currentMode] || !vditor[vditor.currentMode].element) {
        return;
    }
    const range = getEditorRange(vditor);
    if (!range) {
        return;
    }
    const node = range.startContainer as HTMLElement;
    return hasClosestByMatchTag(node, "LI") as HTMLElement;
};

/**
 * 折叠/展开光标所在的列表项及其子项。
 * 若有选中的多个列表项，则整体切换。
 */
export const toggleFoldAtCursor = (vditor: IVditor): boolean => {
    const liElement = getCursorListItem(vditor);
    if (!liElement) {
        return false;
    }
    return toggleFold(liElement);
};

/** 折叠全部含子列表的列表项。 */
export const foldAll = (root: HTMLElement | undefined | null) => {
    if (!root) {
        return;
    }
    root.querySelectorAll("li").forEach((li) => setFolded(li as HTMLElement, true));
};

/** 展开全部列表项。 */
export const unfoldAll = (root: HTMLElement | undefined | null) => {
    if (!root) {
        return;
    }
    root.querySelectorAll("li").forEach((li) => setFolded(li as HTMLElement, false));
};
