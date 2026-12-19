import { afterEach, describe, expect, it } from 'vitest'
import { userEvent } from 'vitest/browser'
import { RichInput } from 'src/rich-input/RichInput'
import { cleanup, mount } from 'src/test-utils/renderInteraction'

/**
 * ASMA-8073 row 154: whitespace-only rich text counts as empty for required checks. The field
 * shows the catalog's Required/Obligatorisk message after blur, clears it on valid input, and
 * keeps consumer-supplied errors in charge.
 */
describe('ASMA-8073 — RichInput required validation trims first', () => {
    afterEach(cleanup)

    const editorOf = (container: HTMLElement): HTMLElement => {
        const editor = container.querySelector<HTMLElement>('.core-ui-rte .ProseMirror')
        if (!editor) throw new Error('No ProseMirror editor rendered')
        return editor
    }

    const blurEditor = async (container: HTMLElement): Promise<void> => {
        await userEvent.click(editorOf(container))
        await userEvent.tab()
    }

    it('shows Required after blur when the content is whitespace-only', async () => {
        const { container } = mount(
            <RichInput dataTest='required-whitespace' required content='<p>   </p>' locale='en' />,
        )

        expect(container.textContent).not.toContain('Required')

        await blurEditor(container)

        expect(container.textContent).toContain('Required')
        expect(container.querySelector('.rte-wrapper.error-state, .rte-wrapper.error-focused-state')).not.toBeNull()
    })

    it('shows Obligatorisk in Norwegian', async () => {
        const { container } = mount(
            <RichInput dataTest='required-whitespace-no' required content='<p>   </p>' locale='no' />,
        )

        await blurEditor(container)

        expect(container.textContent).toContain('Obligatorisk')
        expect(container.textContent).not.toContain('Required')
    })

    it('does not show Required for content that has visible text', async () => {
        const { container } = mount(<RichInput dataTest='required-filled' required content='<p>Hi</p>' />)

        await blurEditor(container)

        expect(container.textContent).not.toContain('Required')
    })

    it('does not show Required for media-only content', async () => {
        const { container } = mount(
            <RichInput
                dataTest='required-image'
                required
                enableImageRendering
                content='<p><img src="https://example.com/a.png"></p>'
            />,
        )

        await blurEditor(container)

        expect(container.textContent).not.toContain('Required')
    })

    it('does not show Required for an optional field', async () => {
        const { container } = mount(<RichInput dataTest='optional-whitespace' content='<p>   </p>' />)

        await blurEditor(container)

        expect(container.textContent).not.toContain('Required')
    })

    it('clears the shown Required message once valid content is entered', async () => {
        const { container } = mount(<RichInput dataTest='required-clear' required content='<p>   </p>' />)

        await blurEditor(container)
        expect(container.textContent).toContain('Required')

        await userEvent.click(editorOf(container))
        await userEvent.keyboard('a')

        expect(container.textContent).not.toContain('Required')
    })

    it('lets a consumer-supplied error and message win', async () => {
        const { container } = mount(
            <RichInput
                dataTest='required-external'
                required
                error
                helperText='Add both a description title and a description text.'
                content='<p>   </p>'
            />,
        )

        await blurEditor(container)

        expect(container.textContent).toContain('Add both a description title and a description text.')
        expect(container.textContent).not.toContain('Required')
    })
})
