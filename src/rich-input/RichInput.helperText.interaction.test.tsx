import { afterEach, describe, expect, it } from 'vitest'
import { RichInput } from 'src/rich-input/RichInput'
import { cleanup, mount } from 'src/test-utils/renderInteraction'

/**
 * ASMA-8073: the helper row was colouring its text with a class of its own, which lost to
 * ui-core's own helper colour. The component lets ui-core own the colour and keeps the text in
 * its own wrapping column beside the icon.
 */
describe('ASMA-8073 — RichInput helper row colour and wrapping', () => {
    afterEach(cleanup)

    const helperOf = (container: HTMLElement, text: string): HTMLParagraphElement => {
        const helper = Array.from(container.querySelectorAll('p')).find((node) =>
            node.textContent?.includes(text),
        )
        if (!helper) throw new Error('No helper row rendered')
        return helper
    }

    const classNames = (element: Element): string[] => Array.from(element.classList)
    const hasColourClass = (element: Element, colour: string): boolean =>
        classNames(element).some((name) => name === `text-${colour}` || name === `ui:text-${colour}`)

    it('passes error to ui-core so the helper text uses the error colour, not the delta colour', () => {
        const message = 'Add both a description title and a description text.'
        const { container } = mount(
            <RichInput dataTest='helper-error' error helperText={message} content='' />,
        )
        const helper = helperOf(container, message)

        expect(hasColourClass(helper, 'error-500')).toBe(true)
        expect(hasColourClass(helper, 'delta-600')).toBe(false)
        expect(helper.textContent).toContain(message)
    })

    it('wraps long helper messages under the text column, not under the icon', () => {
        const message = 'Add both a description title and a description text that is long enough to wrap.'
        const { container } = mount(
            <RichInput dataTest='helper-long' error helperText={message} content='' />,
        )
        const helper = helperOf(container, message)
        const icon = helper.querySelector('svg')
        const text = helper.querySelector('span')

        expect(helper.classList.contains('items-start')).toBe(true)
        expect(icon?.classList.contains('shrink-0')).toBe(true)
        expect(text?.classList.contains('min-w-0')).toBe(true)
        expect(text?.classList.contains('break-words')).toBe(true)
        expect(text?.textContent).toBe(message)
    })
})
