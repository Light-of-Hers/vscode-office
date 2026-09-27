/**
 * 标题折叠（Obsidian 风格）。
 *
 * 与列表折叠共用同一套思路：不向 DOM 插入元素，箭头用 CSS 伪元素绘制、
 * 折叠状态记在标题元素自身的属性上、点击通过坐标命中判断。
 *
 * 折叠范围与列表不同：列表折的是"直接子列表"，标题折的是"紧随其后、
 * 层级不低于本标题的连续块"（遇到同级或更高级标题即停止）。
 */

export const HEADING_FOLDED_ATTRIBUTE = "data-vditor-heading-folded";
/** 标记该标题之后存在可折叠内容（供 CSS 显示箭头） */
export const HEADING_FOLDABLE_ATTRIBUTE = "data-vditor-heading-foldable";

/** 标题几何（与 _list.less 中 ::before 的定位和 border-width 保持一致） */
const ARROW_WIDTH_EM = 0.6;
const ARROW_HEIGHT_EM = 0.34;
/** 箭头相对标题左边缘的偏移：落在标题行左侧留白处 */
const ARROW_LEFT_EM = -0.8;
const ARROW_TOP_EM = 0.42;
/** 命中区域容差（px） */
const HIT_SLOP = 4;

const isHeading = (element: Element | null): element is HTMLElement =>
    !!element && /^H[1-6]$/.test(element.tagName);

/** 标题层级，非标题返回 0。 */
const headingLevel = (element: HTMLElement): number =>
    isHeading(element) ? Number(element.tagName[1]) : 0;

/** 标题的直接父容器（编辑器根）。 */
const headingParent = (heading: HTMLElement): HTMLElement | null =>
    heading.parentElement;

/**
 * 计算某标题应折叠的块序列：从标题的下一个兄弟开始，
 * 直到遇到层级 ≤ 本标题的标题为止。
 */
export const foldedHeadingBlocks = (heading: HTMLElement): HTMLElement[] => {
    const parent = headingParent(heading);
    if (!parent) {
        return [];
    }
    const level = headingLevel(heading);
    const result: HTMLElement[] = [];
    let node = heading.nextElementSibling as HTMLElement | null;
    while (node) {
        if (isHeading(node) && headingLevel(node) <= level) {
            break;
        }
        result.push(node);
        node = node.nextElementSibling as HTMLElement | null;
    }
    return result;
};

export const isHeadingFoldable = (heading: HTMLElement): boolean =>
    isHeading(heading) && foldedHeadingBlocks(heading).length > 0;

export const isHeadingFolded = (heading: HTMLElement): boolean =>
    heading.getAttribute(HEADING_FOLDED_ATTRIBUTE) === "true";

/** 设置标题的折叠状态。折叠时隐藏其下内容。 */
export const setHeadingFolded = (heading: HTMLElement, folded: boolean) => {
    if (!isHeadingFoldable(heading)) {
        return;
    }
    const blocks = foldedHeadingBlocks(heading);
    heading.setAttribute(HEADING_FOLDED_ATTRIBUTE, folded ? "true" : "false");
    for (const block of blocks) {
        if (folded) {
            if (!block.hasAttribute("data-vditor-heading-hidden")) {
                block.setAttribute("data-vditor-heading-hidden", "true");
            }
        } else {
            block.removeAttribute("data-vditor-heading-hidden");
        }
    }
};

export const toggleHeadingFold = (heading: HTMLElement): boolean => {
    if (!isHeadingFoldable(heading)) {
        return false;
    }
    setHeadingFolded(heading, !isHeadingFolded(heading));
    return true;
};

/** 箭头相对视口的位置（与 CSS 中的定位保持一致）。 */
const arrowRect = (heading: HTMLElement) => {
    const styles = getComputedStyle(heading);
    const fontSize = parseFloat(styles.fontSize) || 16;
    const rect = heading.getBoundingClientRect();
    const left = rect.left + ARROW_LEFT_EM * fontSize;
    const top = rect.top + ARROW_TOP_EM * fontSize;
    return {
        left,
        right: left + ARROW_WIDTH_EM * fontSize,
        top,
        bottom: top + ARROW_HEIGHT_EM * fontSize,
    };
};

/** 命中测试：坐标是否落在某标题的折叠箭头上。 */
export const hitTestHeadingArrow = (
    root: HTMLElement | undefined | null,
    clientX: number,
    clientY: number,
): HTMLElement | undefined => {
    if (!root) {
        return undefined;
    }
    const candidates = root.querySelectorAll<HTMLElement>(
        `h1[${HEADING_FOLDABLE_ATTRIBUTE}="true"], h2[${HEADING_FOLDABLE_ATTRIBUTE}="true"], ` +
        `h3[${HEADING_FOLDABLE_ATTRIBUTE}="true"], h4[${HEADING_FOLDABLE_ATTRIBUTE}="true"], ` +
        `h5[${HEADING_FOLDABLE_ATTRIBUTE}="true"], h6[${HEADING_FOLDABLE_ATTRIBUTE}="true"]`,
    );
    for (let i = 0; i < candidates.length; i++) {
        const heading = candidates[i];
        const box = arrowRect(heading);
        if (
            clientX >= box.left - HIT_SLOP && clientX <= box.right + HIT_SLOP &&
            clientY >= box.top - HIT_SLOP && clientY <= box.bottom + HIT_SLOP
        ) {
            return heading;
        }
    }
    return undefined;
};

const headingListenerAttached = new WeakSet<HTMLElement>();

const ensureHeadingClickListener = (root: HTMLElement) => {
    if (headingListenerAttached.has(root)) {
        return;
    }
    headingListenerAttached.add(root);
    root.addEventListener(
        "mousedown",
        (event: MouseEvent) => {
            const heading = hitTestHeadingArrow(root, event.clientX, event.clientY);
            if (heading) {
                event.preventDefault();
                event.stopPropagation();
                toggleHeadingFold(heading);
            }
        },
        true,
    );
};

/**
 * 标记所有可折叠的标题，供 CSS 显示箭头；并同步已有的折叠状态。
 * 应在每次重绘后调用。
 */
export const markFoldableHeadings = (root: HTMLElement | undefined | null) => {
    if (!root) {
        return;
    }
    ensureHeadingClickListener(root);
    root.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6").forEach((heading) => {
        if (isHeadingFoldable(heading)) {
            heading.setAttribute(HEADING_FOLDABLE_ATTRIBUTE, "true");
            // 已折叠的标题：确保其后内容仍处于隐藏状态
            // （编辑可能让新增块漏掉标记，这里补齐）
            if (isHeadingFolded(heading)) {
                for (const block of foldedHeadingBlocks(heading)) {
                    block.setAttribute("data-vditor-heading-hidden", "true");
                }
            }
        } else {
            heading.removeAttribute(HEADING_FOLDABLE_ATTRIBUTE);
            heading.removeAttribute(HEADING_FOLDED_ATTRIBUTE);
        }
    });
};

/** 找到光标所在的标题元素。 */
export const getCursorHeading = (vditor: IVditor): HTMLElement | undefined => {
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
    const heading = element.closest ? element.closest("h1, h2, h3, h4, h5, h6") : null;
    return heading ? (heading as HTMLElement) : undefined;
};

/** 折叠/展开光标所在的标题。 */
export const toggleHeadingFoldAtCursor = (vditor: IVditor): boolean => {
    const heading = getCursorHeading(vditor);
    if (!heading) {
        return false;
    }
    return toggleHeadingFold(heading);
};
