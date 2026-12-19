import { afterEach, describe, expect, it } from 'vitest'
import { RichInput } from 'src/rich-input/RichInput'
import { cleanup, mount } from 'src/test-utils/renderInteraction'

/**
 * ASMA-8073 row 154: the presentational empty state trims first, so whitespace-only content keeps
 * the field looking empty (the floating label rests in the placeholder spot).
 */
describe('ASMA-8073 — RichInput empty state treats whitespace-only content as empty', () => {
    afterEach(cleanup)

    const floatingLabelOf = (container: HTMLElement): HTMLElement => {
        const label = Array.from(container.querySelectorAll('span')).find(
            (node) => node.textContent === 'Message' && node.getAttribute('aria-hidden') === 'true',
        )
        if (!label) throw new Error('No floating label rendered')
        return label
    }

    it('keeps the floating label resting in the placeholder spot for whitespace-only content', () => {
        const { container } = mount(
            <RichInput dataTest='empty-state-whitespace' label='Message' labelPlacement='floating' content='<p>   </p>' />,
        )

        expect(floatingLabelOf(container).style.top).toBe('9px')
    })

    it('shrinks the floating label for content with visible text', () => {
        const { container } = mount(
            <RichInput dataTest='empty-state-text' label='Message' labelPlacement='floating' content='<p>Hi</p>' />,
        )

        expect(floatingLabelOf(container).style.top).toBe('0px')
    })
})
