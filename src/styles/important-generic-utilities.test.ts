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
 * as allowed would be a loophole rather than a fix. A rule is scoped only when an editor-root class
 * (`core-ui-rte`, `rte-wrapper`, `EmojiPickerReact`) belongs to an ancestor compound connected to the
 * subject through descendant or child combinators. Sibling combinators, editor classes inside
 * `:not()`/`:has()`/attribute selectors, and a vendor class on the subject alone do not scope a rule.
 * Editor-owned subject classes (`.tiptap`, `.epr-*`, `.emoji-mart-*`, …) remain allowed, but a
 * generic alternative inside `:is()`/`:where()` still makes the selector generic.
 *
 * Run order: `pnpm build` (writes dist/style.css), then `pnpm test`.
 *
 * This test deliberately does not build. It must inspect the artifact exactly as it is published,
 * and a build step here would hide a stale or mutated stylesheet instead of failing on it.
 */
const stylesheetPath = resolve(process.cwd(), 'dist/style.css')

/** At-rules whose contents are not subject to the guard. */
const ignoredAtRules = new Set(['keyframes', 'font-face', 'page'])

/** Exact editor-root classes that scope the compounds below them. */
const editorRootClassPattern = /^(core-ui-rte|rte-wrapper|EmojiPickerReact)$/

/** Class names the editor owns; an `!important` rule may target these. */
const editorClassPattern =
    /^(core-ui-rte|rte-[\w-]+|EmojiPickerReact|epr-[\w-]+|emoji-mart-[\w-]+|tiptap|ProseMirror)$/

/**
 * Attribute values that name a layout utility. `[class~="p-1"]` and the substring forms are another
 * way to target a host utility without writing a class selector.
 */
const genericUtilityNamePattern =
    /^(?:p|pl|pr|pt|pb|px|py|m|ml|mr|mt|mb|mx|my)-(?:\d+(?:\.\d+)?|px|auto)$/

type Combinator = ' ' | '>' | '+' | '~'

type SelectorPart = {
    /** Combinator between the previous compound and this one; `null` on the first compound. */
    combinator: Combinator | null
    compound: string
}

/** A class-name character; non-ASCII is valid in a class and never part of an escape. */
const isClassNameCharacter = (character: string) =>
    /[\w-]/.test(character) || character.charCodeAt(0) >= 0x80

/** Split a selector list entry into compounds, recording the top-level combinator before each. */
const splitSelector = (selector: string): SelectorPart[] => {
    const parts: SelectorPart[] = []
    let current = ''
    let combinator: Combinator | null = null
    let parentheses = 0
    let brackets = 0
    let quote: string | null = null

    const pushPart = () => {
        const compound = current.trim()
        if (!compound) return
        parts.push({
            combinator: parts.length === 0 ? null : combinator ?? ' ',
            compound,
        })
        current = ''
        combinator = null
    }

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

        if (parentheses === 0 && brackets === 0 && /[\s>+~]/.test(character)) {
            pushPart()
            if (/[>+~]/.test(character)) combinator = character as Combinator
            continue
        }

        current += character
    }

    pushPart()
    return parts
}

/** Split an `:is()`/`:where()` argument list on top-level commas. */
const splitTopLevelCommas = (input: string): string[] => {
    const alternatives: string[] = []
    let current = ''
    let parentheses = 0
    let brackets = 0
    let quote: string | null = null

    for (let index = 0; index < input.length; index += 1) {
        const character = input[index] ?? ''

        if (quote) {
            current += character
            if (character === '\\') {
                current += input[index + 1] ?? ''
                index += 1
            } else if (character === quote) {
                quote = null
            }
            continue
        }

        if (character === '\\') {
            current += character + (input[index + 1] ?? '')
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

        if (character === ',' && parentheses === 0 && brackets === 0) {
            alternatives.push(current.trim())
            current = ''
            continue
        }

        current += character
    }

    alternatives.push(current.trim())
    return alternatives.filter(Boolean)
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

/** Index just after the quoted string that starts at `openIndex`. */
const skipQuotedString = (text: string, openIndex: number): number => {
    const quote = text[openIndex]
    let index = openIndex + 1
    while (index < text.length && text[index] !== quote) {
        if (text[index] === '\\') index += 1
        index += 1
    }
    return index + 1
}

/**
 * Class names in one compound selector. Classes inside `:is()`/`:where()` count; anything inside
 * `:not()`, `:has()` or an attribute selector does not constrain the subject.
 */
const extractClasses = (compoundSelector: string): string[] => {
    const classes: string[] = []

    for (let index = 0; index < compoundSelector.length; ) {
        const character = compoundSelector[index] ?? ''

        if (character === '\\') {
            index += 2
            continue
        }

        if (character === '"' || character === "'") {
            index = skipQuotedString(compoundSelector, index)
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

const classAttributePattern =
    /^\[\s*class\s*(~=|\*=|\^=|\$=|\|=|=)\s*(?:"((?:\\.|[^"])*)"|'((?:\\.|[^'])*)'|((?:\\.|[^\]\s])+))\s*(?:[is]\s*)?\]$/i

const unescapeCssString = (value: string) => value.replace(/\\(.)/g, '$1')

/** True when a `[class…]` selector in the compound names a generic utility value. */
const hasGenericUtilityAttribute = (compoundSelector: string): boolean => {
    for (let index = 0; index < compoundSelector.length; ) {
        const character = compoundSelector[index] ?? ''

        if (character === '\\') {
            index += 2
            continue
        }

        if (character === '"' || character === "'") {
            index = skipQuotedString(compoundSelector, index)
            continue
        }

        if (character === '[') {
            const end = findClosingBracket(compoundSelector, index)
            const match = classAttributePattern.exec(compoundSelector.slice(index, end + 1))
            if (match) {
                const rawValue = match[2] ?? match[3] ?? match[4] ?? ''
                const names = unescapeCssString(rawValue).split(/\s+/).filter(Boolean)
                if (names.some((name) => genericUtilityNamePattern.test(name))) return true
            }
            index = end + 1
            continue
        }

        const ignoredPseudo = /^:(?:not|has)\(/i.exec(compoundSelector.slice(index))
        if (ignoredPseudo) {
            index = findClosingParenthesis(compoundSelector, index + ignoredPseudo[0].length - 1) + 1
            continue
        }

        index += 1
    }

    return false
}

/**
 * A compound is generic when an `:is()`/`:where()` alternative or a class attribute targets a
 * generic utility, or when it carries classes and none of them is editor-owned.
 */
const isGenericCompound = (compoundSelector: string): boolean => {
    if (hasGenericIsAlternative(compoundSelector)) return true
    if (hasGenericUtilityAttribute(compoundSelector)) return true

    const classes = extractClasses(compoundSelector)
    return classes.length > 0 && classes.every((className) => !editorClassPattern.test(className))
}

/** True when any `:is()`/`:where()` alternative is itself generic. */
const hasGenericIsAlternative = (compoundSelector: string): boolean => {
    for (let index = 0; index < compoundSelector.length; ) {
        const character = compoundSelector[index] ?? ''

        if (character === '\\') {
            index += 2
            continue
        }

        if (character === '"' || character === "'") {
            index = skipQuotedString(compoundSelector, index)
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

        const listPseudo = /^:(?:is|where)\(/i.exec(compoundSelector.slice(index))
        if (listPseudo) {
            const openIndex = index + listPseudo[0].length - 1
            const end = findClosingParenthesis(compoundSelector, openIndex)
            const alternatives = splitTopLevelCommas(compoundSelector.slice(openIndex + 1, end))
            if (alternatives.some(isGenericUtilitySelector)) return true
            index = end + 1
            continue
        }

        index += 1
    }

    return false
}

/**
 * A selector is scoped when an editor-root class owns an ancestor compound and every combinator
 * between that compound and the subject is descendant (` `) or child (`>`).
 */
const isScopedSelector = (parts: SelectorPart[]): boolean => {
    for (let rootIndex = parts.length - 2; rootIndex >= 0; rootIndex -= 1) {
        const rootClasses = extractClasses(parts[rootIndex]?.compound ?? '')
        if (!rootClasses.some((className) => editorRootClassPattern.test(className))) continue

        const connectedByAncestry = parts
            .slice(rootIndex + 1)
            .every((part) => part.combinator === ' ' || part.combinator === '>')
        if (connectedByAncestry) return true
    }

    return false
}

/** A selector-list entry is generic when it is not scoped and its subject compound is generic. */
const isGenericUtilitySelector = (selector: string): boolean => {
    const parts = splitSelector(selector)
    if (parts.length === 0) return false
    if (isScopedSelector(parts)) return false
    return isGenericCompound(parts[parts.length - 1]?.compound ?? '')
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
        '.rte-wrapper ~ .p-1{padding:.25rem!important}',
        '.rte-wrapper + .p-1{padding:.25rem!important}',
        ':not(.core-ui-rte) .p-1{padding:.25rem!important}',
        'body:has(.core-ui-rte) .p-1{padding:.25rem!important}',
        ':is(.tiptap, .p-1){padding:.25rem!important}',
        '[class~="p-1"]{padding:.25rem!important}',
        '[class*="pl-3"]{padding:.25rem!important}',
        '[class^="p-1"]{padding:.25rem!important}',
    ])('flags %s', (css) => {
        expect(findOffenders(css)).toHaveLength(1)
    })

    it.each([
        '.core-ui-rte .p-1{padding:.25rem!important}',
        '.core-ui-rte > .p-1{padding:.25rem!important}',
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
                'Keep editor rules scoped below an editor-root ancestor (descendant or child) or ' +
                'drop the !important. Offending rules in dist/style.css:\n' +
                offenders.map((offender) => `  - ${offender}`).join('\n'),
        ).toEqual([])
    })

    it('pins every remaining !important declaration to its selector and property', () => {
        expect(existsSync(stylesheetPath)).toBe(true)

        const root = postcss.parse(readFileSync(stylesheetPath, 'utf8'), { from: stylesheetPath })
        const importantDeclarations: Array<{ selector: string; property: string }> = []
        root.walkRules((rule) => {
            if (isInIgnoredAtRule(rule)) return

            for (const node of rule.nodes) {
                if (node.type === 'decl' && node.important) {
                    importantDeclarations.push({ selector: rule.selector, property: node.prop })
                }
            }
        })

        expect(
            importantDeclarations,
            'The guard above is only meaningful while every remaining !important declaration is ' +
                'known. These selectors are third-party vendor component roots, not rules scoped ' +
                'below an editor-root ancestor. If a declaration is intentional, pin it here; if a ' +
                'generic utility arrives, remove it instead.',
        ).toEqual([
            { selector: '.EmojiPickerReact', property: '--epr-picker-border-radius' },
            { selector: '.EmojiPickerReact', property: '--epr-picker-border-color' },
            { selector: '.emoji-mart-bar', property: 'background' },
        ])
    })
})
