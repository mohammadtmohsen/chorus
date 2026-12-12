import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { Entry } from './Entry.js'
import {
  EMPTY_VIEW,
  reduceEvents,
  type MessagePassage,
  type TranscriptMessage,
} from './transcript.js'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: { objective?: string; title?: string }) =>
      key === 'forwardTask.context'
        ? (values?.objective ?? key)
        : [key, values?.title].filter(Boolean).join(' '),
  }),
}))

const notice = (detail: string): TranscriptMessage => ({
  key: 'forward-context',
  eventId: 'forward-context',
  actor: 'system',
  kind: 'notice',
  text: '',
  status: 'complete',
  at: 1,
  noticeCode: 'contextCarried',
  detail,
})

describe('Forward context notices', () => {
  it('counts the collapsed preview when deciding whether a task is truncated', () => {
    const markup = renderToStaticMarkup(
      <Entry message={notice('Fix' + '\n '.repeat(100) + 'API retries.')} />
    )
    expect(markup).toContain('Fix API retries.')
    expect(markup).not.toContain('…')
    expect(markup).not.toContain('<details')
  })

  it('keeps a long objective behind disclosure and cuts the visible Unicode preview safely', () => {
    const detail = '🌍'.repeat(130)
    const markup = renderToStaticMarkup(<Entry message={notice(detail)} />)
    expect(markup).toContain('🌍'.repeat(120) + '…')
    expect(markup).toContain('<details')
    expect(markup).toContain(detail)
    expect(markup).not.toMatch(/[\uD800-\uDFFF]/u)
  })
})

describe('Forward at the end of a reply', () => {
  const reply = (over: Partial<TranscriptMessage> = {}): TranscriptMessage => ({
    key: 'm1',
    eventId: 'e-reply',
    actor: 'claude',
    kind: 'message',
    text: 'The parser now retries three times.',
    status: 'complete',
    at: 1,
    ...over,
  })
  const forward = (): void => undefined
  const FORWARD = 'data-entry-action="forward"'

  it('offers Send to on enabled replies and Back only when there is an origin', () => {
    const parent = { conversationId: 'A', title: 'Release' }
    const render = (enabled: boolean, hasParent: boolean): string =>
      renderToStaticMarkup(
        <Entry
          message={reply()}
          onForward={forward}
          onPass={enabled ? forward : undefined}
          passParent={hasParent ? parent : undefined}
        />
      )
    expect(render(false, true)).not.toMatch(/conversation\.(backTo|sendTo)/)
    expect(render(true, false)).toContain('conversation.sendTo')
    expect(render(true, false)).not.toContain('conversation.backTo')
    expect(render(true, true)).toContain('conversation.backTo Release')
  })

  it('is offered on a finished reply even with no Explain', () => {
    const markup = renderToStaticMarkup(<Entry message={reply()} onForward={forward} />)
    expect(markup).toContain(FORWARD)
    expect(markup).toContain('conversation.forwardReply<')
    expect(markup).toContain('title="conversation.forwardReplyHint"')
    expect(markup).toContain('type="button"')
    expect(markup).toContain('entry-actions-row')
    expect(markup).not.toContain('entry-actions-end')
  })

  it('is offered on an older reply that is not the final one, and on a summary-only reply', () => {
    const older = <Entry message={reply()} final={false} onForward={forward} />
    expect(renderToStaticMarkup(older)).toContain(FORWARD)
    const summaryOnly = reply({
      text: '',
      summary: ['only this'],
      fullText: '## Summary\n- only this\n',
    })
    expect(renderToStaticMarkup(<Entry message={summaryOnly} onForward={forward} />)).toContain(
      FORWARD
    )
  })

  it('is refused on unfinished, empty, user, system and non-message rows, or with no route', () => {
    const refused: { name: string; message: TranscriptMessage; route?: boolean }[] = [
      { name: 'streaming', message: reply({ status: 'streaming' }) },
      { name: 'empty', message: reply({ text: '  ' }) },
      { name: 'user', message: reply({ actor: 'user' }) },
      { name: 'system', message: reply({ actor: 'system' }) },
      { name: 'reasoning', message: reply({ kind: 'reasoning' }) },
      { name: 'tool', message: reply({ kind: 'tool' }) },
      { name: 'no event id', message: reply({ eventId: '' }) },
      { name: 'no route', message: reply(), route: false },
    ]
    for (const { name, message, route } of refused) {
      const markup = renderToStaticMarkup(
        <Entry message={message} {...(route === false ? {} : { onForward: forward })} />
      )
      expect(markup, name).not.toContain(FORWARD)
    }
  })

  it('puts Explain and Send to on the first line, then Back and Forward on the second', () => {
    const markup = renderToStaticMarkup(
      <Entry
        message={reply()}
        final
        onExplain={() => undefined}
        onForward={forward}
        onPass={forward}
        passParent={{ conversationId: 'A', title: 'Release' }}
      />
    )
    const order = [
      markup.indexOf('data-entry-action="explain"'),
      markup.indexOf('entry-actions-end'),
      markup.indexOf('conversation.sendTo'),
      markup.indexOf('entry-actions-row'),
      markup.indexOf('conversation.backTo Release'),
      markup.indexOf(FORWARD),
    ]
    expect(order.every((at) => at > -1)).toBe(true)
    expect([...order].sort((left, right) => left - right)).toEqual(order)
  })
})

function renderSentPassages(passages: readonly MessagePassage[]): string {
  const { messages } = reduceEvents(EMPTY_VIEW, [
    {
      id: 'sent',
      conversationId: 'A',
      actor: 'user',
      type: 'user.message',
      seq: 1,
      createdAt: 1,
      payload: {
        text: 'Use both findings.',
        passages,
      },
    },
  ])
  const sent = messages[0]
  if (sent === undefined) throw new Error('user message missing')
  return renderToStaticMarkup(<Entry message={sent} />)
}

it('renders verified and user-attributed passages in the stored order under the sent message', () => {
  const markup = renderSentPassages([
    { sourceTitle: 'Research', text: 'First finding.', verified: true },
    { sourceTitle: 'Mobile', text: 'Second finding.', verified: false },
  ])
  expect(markup).toMatch(
    /Use both findings\..+?conversation\.passageFrom Research<\/figcaption><blockquote>.+?First finding\..+?conversation\.passageUserFrom Mobile<\/figcaption><blockquote>.+?Second finding\./s
  )
})

it('renders bold text and list items inside a passage quote', () => {
  const markup = renderSentPassages([
    { sourceTitle: 'Research', text: '**bold**\n\n- First item\n- Second item', verified: true },
  ])
  const quote = /<blockquote>(.*?)<\/blockquote>/s.exec(markup)?.[1] ?? ''
  expect(/<strong>(.*?)<\/strong>/s.exec(quote)?.[1]).toContain('bold')
  const list = /<ul\b[^>]*>(.*?)<\/ul>/s.exec(quote)?.[1] ?? ''
  const items = Array.from(list.matchAll(/<li\b[^>]*>(.*?)<\/li>/gs), ([, content]) => content)
  expect(items).toEqual([
    expect.stringContaining('First item'),
    expect.stringContaining('Second item'),
  ])
  expect(quote).not.toContain('**')
})
