import { isNodeEmpty } from '@tiptap/core'

type RichTextDoc = Parameters<typeof isNodeEmpty>[0]

/**
 * ASMA-8073 row 154: emptiness is judged on the visible content, trimming whitespace first, so a
 * rich text field holding only spaces counts as empty for required checks. Unlike Tiptap's
 * `editor.isEmpty`, whitespace-only text nodes are ignored, while non-text content (images,
 * embeds, …) still counts as content.
 */
export const isRichTextDocEmpty = (doc: RichTextDoc): boolean => isNodeEmpty(doc, { ignoreWhitespace: true })
