import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ api: vi.fn<(url: string, init?: RequestInit) => Promise<Response>>() }))

vi.mock('@/lib/api', () => ({ api: mocks.api }))

import { buildStoryGuide } from './story-guide.api'

const STATUS = { fileId: 812, textKey: null, canManage: true, build: { allowed: true }, guide: null, job: null }

function sentBody(): unknown {
  return JSON.parse(String(mocks.api.mock.calls.at(-1)?.[1]?.body))
}

describe('buildStoryGuide', () => {
  beforeEach(() => {
    mocks.api.mockReset().mockImplementation(() => Promise.resolve(new Response(JSON.stringify(STATUS), { status: 202 })))
  })

  it('sends what it always sent when no variant is picked', async () => {
    expect(await buildStoryGuide(7, 812, 'build')).toEqual(STATUS)
    expect(mocks.api.mock.calls[0]?.[0]).toBe('/api/v1/books/7/story-guide')
    expect(sentBody()).toEqual({ fileId: 812, kind: 'build' })
    await buildStoryGuide(7, null, 'update')
    expect(sentBody()).toEqual({ kind: 'update' })
  })

  it('names the picked variant', async () => {
    await buildStoryGuide(7, 812, 'build', 'nonfiction')
    expect(sentBody()).toEqual({ fileId: 812, kind: 'build', variant: 'nonfiction' })
    await buildStoryGuide(7, 812, 'rebuild', 'fiction')
    expect(sentBody()).toEqual({ fileId: 812, kind: 'rebuild', variant: 'fiction' })
  })
})
