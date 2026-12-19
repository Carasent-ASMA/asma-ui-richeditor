import { getSchema } from '@tiptap/core'
import Image from '@tiptap/extension-image'
import { describe, expect, it } from 'vitest'
import { resolveDefaultExtensions } from './EditorExtensions'
import { isRichTextDocEmpty } from './isEmpty'

const extensions = [...resolveDefaultExtensions(), Image.configure({ inline: true })]
const schema = getSchema(extensions)

const nodeType = (name: string) => {
    const type = schema.nodes[name]
    if (!type) throw new Error(`Missing node type ${name}`)
    return type
}
const markType = (name: string) => {
    const type = schema.marks[name]
    if (!type) throw new Error(`Missing mark type ${name}`)
    return type
}

const paragraphType = nodeType('paragraph')
const headingType = nodeType('heading')
const imageType = nodeType('image')
const docType = nodeType('doc')
const boldType = markType('bold')

type RichNode = ReturnType<typeof paragraphType.create>
type RichMark = ReturnType<typeof boldType.create>

const paragraph = (...content: RichNode[]): RichNode =>
    paragraphType.create(null, content.length ? content : undefined)
const heading = (...content: RichNode[]): RichNode => headingType.create({ level: 1 }, content.length ? content : undefined)
const text = (value: string, marks?: readonly RichMark[]): RichNode => schema.text(value, marks)
const image = (): RichNode => imageType.create({ src: 'https://example.com/a.png' })
const doc = (...content: RichNode[]): RichNode => docType.create(null, content)

describe('ASMA-8073 row 154 — whitespace-only rich text is empty', () => {
    it.each([
        ['an empty paragraph', doc(paragraph())],
        ['spaces', doc(paragraph(text('   ')))],
        ['a non-breaking space', doc(paragraph(text('\u00a0')))],
        ['tabs and newlines', doc(paragraph(text(' \n\t ')))],
        ['empty paragraphs around a whitespace one', doc(paragraph(text('   ')), paragraph())],
        ['bold whitespace', doc(paragraph(text('   ', [boldType.create()])))],
    ])('treats %s as empty', (_name, node) => {
        expect(isRichTextDocEmpty(node)).toBe(true)
    })

    it.each([
        ['text', doc(paragraph(text('a')))],
        ['text with surrounding spaces', doc(paragraph(text(' a ')))],
        ['a whitespace paragraph beside text', doc(paragraph(text('   ')), paragraph(text('a')))],
        ['a heading with text', doc(heading(text('   ')), paragraph(text('Title')))],
        ['an image', doc(paragraph(image()))],
    ])('keeps %s as content', (_name, node) => {
        expect(isRichTextDocEmpty(node)).toBe(false)
    })
})
