/**
 * mb_encode_numericentity($s, [0x80, 0x10FFFF, 0, 0x1FFFFF]): every non-ASCII character as "&#N;".
 * @param {string} s
 * @returns {string}
 */
export function numericEntities(s: string): string;
/**
 * Character and entity references in HTML text or attribute values, decoded as libxml2 does
 * (htmlParseReference / htmlParseCharRef / htmlParseEntityRef).
 * @param {string} s
 * @returns {string}
 */
export function decodeHtml(s: string): string;
/**
 * Parses an HTML page into a libxml2-shaped tree.
 * @param {string} html
 * @returns {HNode} the document
 */
export function parseHtml(html: string): HNode;
/**
 * The document element (first element child of the document), or null.
 * @param {HNode} doc
 * @returns {HNode|null}
 */
export function documentElement(doc: HNode): HNode | null;
/**
 * Descendant elements in document order (getElementsByTagName('*'), XPath "//*").
 * @param {HNode} root
 * @returns {HNode[]}
 */
export function elements(root: HNode): HNode[];
/**
 * Descendant elements with a tag name, in document order ("//tag").
 * @param {HNode} root
 * @param {string} name
 * @returns {HNode[]}
 */
export function find(root: HNode, name: string): HNode[];
/**
 * DOM textContent: for a document or element the text and CDATA of every descendant (no comments
 * or processing instructions); for any other node its own content.
 * @param {HNode} n
 * @returns {string}
 */
export function textContent(n: HNode): string;
/**
 * getAttribute(): the value, '' when absent.
 * @param {HNode} el
 * @param {string} name
 * @returns {string}
 */
export function attr(el: HNode, name: string): string;
/**
 * hasAttribute().
 * @param {HNode} el
 * @param {string} name
 * @returns {boolean}
 */
export function hasAttr(el: HNode, name: string): boolean;
/**
 * Removes a node from its parent (removeChild); a no-op once detached.
 * @param {HNode} n
 */
export function remove(n: HNode): void;
/**
 * Whether `n` is still inside `root` (not removed with an ancestor).
 * @param {HNode} n
 * @param {HNode} root
 * @returns {boolean}
 */
export function attached(n: HNode, root: HNode): boolean;
/**
 * Parses a well-formed XML document (DOMDocument::loadXML without a DTD). Null when it is not
 * well-formed: mismatched or unclosed tags, text or a second element outside the root, unquoted
 * or duplicate attributes, bad references, a misplaced XML declaration.
 * @param {string} xml
 * @returns {HNode|null} the root element
 */
export function parseXml(xml: string): HNode | null;
/**
 * The local part of an XML name ("image:loc" → "loc").
 * @param {string} name
 * @returns {string}
 */
export function localName(name: string): string;
export type HNode = {
    type: "document" | "element" | "text" | "cdata" | "comment" | "pi";
    /**
     * element name (lower case in HTML), '' otherwise
     */
    name: string;
    attrs: Map<string, string>;
    children: HNode[];
    parent: HNode | null;
    /**
     * text, CDATA, comment or PI content
     */
    data: string;
};
