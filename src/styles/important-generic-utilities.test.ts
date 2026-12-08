import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import postcss, { type Declaration, type Rule } from 'postcss'
import { describe, expect, it } from 'vitest'

/**
 * ASMA-9276 guard: the published stylesheet must not contain an `!important` declaration on a
 * generic utility selector.
 *
 * `asma-app-chat` imports `dist/style.css` globally. A rule such as
 * `.p-1 { padding: .25rem !important }` therefore beats a host app's own `.p-1 { padding: 1rem }`
 * regardless of specificity, and a host pill with `p-1 pl-3` renders at 4px instead of 12px whenever
 * this sheet loads last. The package used to embed all of `asma-ui-core/dist/style.css`, which
 * supplied hundreds of those rules. It no longer embeds that stylesheet (ASMA-9276); this guard
 * keeps the utility copy from coming back.
 *
 * `@layer` does not exempt a rule: a layered `!important` beats an unlayered one, so treating layers
 * as allowed would be a loophole rather than a fix. Classes are allowed only when the rule targets
 * the editor's own class names, either directly or below an editor-root ancestor.
 *
 * Run order: `pnpm build` (writes dist/style.css), then `pnpm test`.
 *
 * This test deliberately does not build. It must inspect the artifact exactly as it is published,
 * and a build step here would hide a stale or mutated stylesheet instead of failing on it.
 */
const stylesheetPath = resolve(process.cwd(), 'dist/style.css')

/** At-rules whose contents are not subject to the guard. */
const ignoredAtRules = new Set(['keyframes', 'font-face', 'page'])

/** Class names the editor owns; an `!important` rule may target these. */
const editorClassPattern =
    /^(core-ui-rte|rte-[\w-]+|EmojiPickerReact|epr-[\w-]+|emoji-mart-[\w-]+|tiptap|ProseMirror)$/

/** An ancestor compound selector that scopes the rest of the selector to the editor root. */
const scopedAncestorPattern = /\.(?:core-ui-rte|rte-wrapper|EmojiPickerReact)(?![\w-])/

/** A class-name character; non-ASCII is valid in a class and never part of an escape. */
const isClassNameCharacter = (character: string) =>
    /[\w-]/.test(character) || character.charCodeAt(0) >= 0x80

/** Split a selector list entry at top-level combinators, ignoring `()` and `[]` contents. */
const splitSelector = (selector: string): string[] => {
    const parts: string[] = []
    let current = ''
    let parentheses = 0
    let brackets = 0
    let quote: string | null = null

    for (let index = 0; index < selector.length; index += 1) {
        const character = selector[index] ?? ''

        if (quote) {
            current += character
            if (character === '\\') {
                current += selector[index + 1] ?? ''
                index += 1
            } else if (character === quote) {
                quote = null
            }
            continue
        }

        if (character === '\\') {
            current += character + (selector[index + 1] ?? '')
            index += 1
            continue
        }

        if (character === '"' || character === "'") {
            quote = character
            current += character
            continue
        }

        if (character === '(') parentheses += 1
        if (character === ')') parentheses = Math.max(0, parentheses - 1)
        if (character === '[') brackets += 1
        if (character === ']') brackets = Math.max(0, brackets - 1)

        const isTopLevelCombinator =
            parentheses === 0 && brackets === 0 && /[\s>+~]/.test(character)
        if (isTopLevelCombinator) {
            if (current.trim()) parts.push(current.trim())
            current = ''
            continue
        }

        current += character
    }

    if (current.trim()) parts.push(current.trim())
    return parts
}

/** Index of the `)` matching the `(` at `openIndex`; ignores strings and escaped characters. */
const findClosingParenthesis = (text: string, openIndex: number): number => {
    let depth = 0
    for (let index = openIndex; index < text.length; index += 1) {
        const character = text[index] ?? ''
        if (character === '\\') {
            index += 1
            continue
        }
        if (character === '"' || character === "'") {
            const closingQuote = character
            index += 1
            while (index < text.length && text[index] !== closingQuote) {
                if (text[index] === '\\') index += 1
                index += 1
            }
            continue
        }
        if (character === '(') depth += 1
        if (character === ')') {
            depth -= 1
            if (depth === 0) return index
        }
    }
    return text.length
}

/** Index of the `]` matching the `[` at `openIndex`; ignores strings and escaped characters. */
const findClosingBracket = (text: string, openIndex: number): number => {
    let depth = 0
    for (let index = openIndex; index < text.length; index += 1) {
        const character = text[index] ?? ''
        if (character === '\\') {
            index += 1
            continue
        }
        if (character === '"' || character === "'") {
            const closingQuote = character
            index += 1
            while (index < text.length && text[index] !== closingQuote) {
                if (text[index] === '\\') index += 1
                index += 1
            }
            continue
        }
        if (character === '[') depth += 1
        if (character === ']') {
            depth -= 1
            if (depth === 0) return index
        }
    }
    return text.length
}

/** Class names in one compound selector; `:not()`/`:has()` arguments do not constrain the subject. */
const extractClasses = (compoundSelector: string): string[] => {
    const classes: string[] = []

    for (let index = 0; index < compoundSelector.length; ) {
        const character = compoundSelector[index] ?? ''

        if (character === '\\') {
            index += 2
            continue
        }

        if (character === '"' || character === "'") {
            const closingQuote = character
            index += 1
            while (index < compoundSelector.length && compoundSelector[index] !== closingQuote) {
                if (compoundSelector[index] === '\\') index += 1
                index += 1
            }
            index += 1
            continue
        }

        if (character === '[') {
            index = findClosingBracket(compoundSelector, index) + 1
            continue
        }

        const ignoredPseudo = /^:(?:not|has)\(/i.exec(compoundSelector.slice(index))
        if (ignoredPseudo) {
            index = findClosingParenthesis(compoundSelector, index + ignoredPseudo[0].length - 1) + 1
            continue
        }

        if (character === '.') {
            let name = ''
            let nameIndex = index + 1
            while (nameIndex < compoundSelector.length) {
                if (compoundSelector[nameIndex] === '\\') {
                    name += compoundSelector[nameIndex + 1] ?? ''
                    nameIndex += 2
                    continue
                }
                if (!isClassNameCharacter(compoundSelector[nameIndex] ?? '')) break
                name += compoundSelector[nameIndex] ?? ''
                nameIndex += 1
            }
            if (name) classes.push(name)
            index = nameIndex
            continue
        }

        index += 1
    }

    return classes
}

/**
 * A selector is a generic utility when the subject (last compound selector) carries at least one
 * class and none of them is an editor class. An editor-root ancestor scopes the whole selector.
 */
const isGenericUtilitySelector = (selector: string): boolean => {
    const parts = splitSelector(selector)
    if (parts.length === 0) return false

    if (parts.slice(0, -1).some((part) => scopedAncestorPattern.test(part))) return false

    const classes = extractClasses(parts[parts.length - 1] ?? '')
    return classes.length > 0 && classes.every((className) => !editorClassPattern.test(className))
}

/** A rule is exempt when any ancestor at-rule is `@keyframes`, `@font-face` or `@page`. */
const isInIgnoredAtRule = (rule: Rule): boolean => {
    for (let ancestor = rule.parent; ancestor && ancestor.type !== 'root'; ancestor = ancestor.parent) {
        if (ancestor.type === 'atrule' && ignoredAtRules.has(ancestor.name.toLowerCase())) return true
    }
    return false
}

const hasImportantDeclaration = (rule: Rule) =>
    rule.nodes.some((node): node is Declaration => node.type === 'decl' && Boolean(node.important))

/** Offender descriptions for a stylesheet, in source order. */
const findOffenders = (css: string, from = 'stylesheet'): string[] => {
    const root = postcss.parse(css, { from })
    const offenders: string[] = []

    root.walkRules((rule) => {
        if (isInIgnoredAtRule(rule) || !hasImportantDeclaration(rule)) return

        const genericSelectors = rule.selectors.filter(isGenericUtilitySelector)
        if (genericSelectors.length === 0) return

        const importantDeclarations = rule.nodes
            .filter((node): node is Declaration => node.type === 'decl' && Boolean(node.important))
            .map((node) => `${node.prop}: ${node.value} !important`)
        const start = rule.source?.start
        const location = start ? `line ${start.line}, column ${start.column}` : 'unknown location'
        offenders.push(
            `${location}: ${genericSelectors.join(', ')} { ${importantDeclarations.join('; ')} }`,
        )
    })

    return offenders
}

describe('important generic utility classifier', () => {
    it.each([
        '.p-1{padding:.25rem!important}',
        '@layer utilities{.p-1{padding:.25rem!important}}',
        '@media(min-width:768px){.md\\:p-1{padding:.25rem!important}}',
        '.tiptap,.p-1{padding:.25rem!important}',
        ':is(.p-1){padding:.25rem!important}',
        '.group:hover .group-hover\\:p-1{padding:.25rem!important}',
    ])('flags %s', (css) => {
        expect(findOffenders(css)).toHaveLength(1)
    })

    it.each([
        '.core-ui-rte .p-1{padding:.25rem!important}',
        '.rte-wrapper:not(.p-1) .tiptap{padding:0!important}',
        '.p-1{padding:.25rem}',
        '@keyframes fade{.p-1{opacity:0!important}}',
    ])('allows %s', (css) => {
        expect(findOffenders(css)).toEqual([])
    })
})

describe('built stylesheet (dist/style.css)', () => {
    it('has no !important rule on a generic utility selector', () => {
        expect(
            existsSync(stylesheetPath),
            `dist/style.css was not found at ${stylesheetPath}. Run "pnpm build" before "pnpm test": ` +
                'this guard reads the built stylesheet, not the source CSS.',
        ).toBe(true)

        const offenders = findOffenders(readFileSync(stylesheetPath, 'utf8'), stylesheetPath)

        expect(
            offenders,
            'Generic utility rules with !important beat host-app rules regardless of specificity. ' +
                'Keep editor rules scoped to an editor-root ancestor or drop the !important. ' +
                'Offending rules in dist/style.css:\n' +
                offenders.map((offender) => `  - ${offender}`).join('\n'),
        ).toEqual([])
    })

    it('keeps only the editor-scoped !important rules', () => {
        expect(existsSync(stylesheetPath)).toBe(true)

        const root = postcss.parse(readFileSync(stylesheetPath, 'utf8'), { from: stylesheetPath })
        const importantSelectors: string[] = []
        root.walkRules((rule) => {
            if (!isInIgnoredAtRule(rule) && hasImportantDeclaration(rule)) {
                importantSelectors.push(rule.selector)
            }
        })

        expect(
            importantSelectors.sort(),
            'The guard above is only meaningful while the remaining !important rules are the ' +
                'editor-scoped ones. If a new scoped rule is intentional, update this list; if a ' +
                'generic utility arrives, remove it instead.',
        ).toEqual(['.EmojiPickerReact', '.emoji-mart-bar'])
    })
})
