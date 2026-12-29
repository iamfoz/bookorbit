import { computed, onBeforeUnmount, onMounted, ref, toValue, watch, type MaybeRefOrGetter } from 'vue'
import { toast } from 'vue-sonner'
import { Permission, type StoryGuideCopiesChoice, type StoryGuideFixesChoice, type StoryGuideStatus, type StoryGuideVariant } from '@bookorbit/types'

import { usePermissions } from '@/features/auth/composables/usePermissions'
import { useAppInfo } from '@/features/settings/composables/useAppInfo'
import { ApiError, errorMessage } from '@/lib/api-json'
import { buildStoryGuide, cancelStoryGuide, deleteStoryGuide, getStoryGuideStatus, matchStoryGuide, retryStoryGuide } from '../api/story-guide.api'
import { storyGuideVariantChoice } from '../lib/story-guide-build-view'
import { watchStoryGuide } from '../lib/story-guide-socket'
import {
  isStoryGuideBuilding,
  isStoryGuideChecking,
  storyGuidePresentation,
  storyGuideReaderView,
  type StoryGuidePresentation,
  type StoryGuideServerAction,
} from '../lib/story-guide-presentation'

export const STORY_GUIDE_FIRST_POLL_MS = 5_000
export const STORY_GUIDE_LONGEST_POLL_MS = 60_000
export const STORY_GUIDE_PAUSED_POLL_MS = 30_000
export const STORY_GUIDE_CHECKING_AGAIN_MS = 3_000
export const STORY_GUIDE_STILL_THE_CASE_MS = 4_000

/** A refusal the same ask would meet again; anything else (offline, a server error, too many asks) may pass. */
function isLastingRefusal(reason: unknown): boolean {
  return reason instanceof ApiError && reason.status >= 400 && reason.status < 500 && reason.status !== 408 && reason.status !== 429
}

function failureKey(action: StoryGuideServerAction): string {
  switch (action) {
    case 'build':
    case 'update':
    case 'rebuild':
      return 'book.detail.storyGuide.failed.build'
    case 'retry':
    case 'keepBuilding':
    case 'resume':
      return 'book.detail.storyGuide.failed.retry'
    case 'cancelBuild':
    case 'dismiss':
      return 'book.detail.storyGuide.failed.cancel'
    case 'delete':
      return 'book.detail.storyGuide.failed.delete'
    case 'useOffer':
    case 'skipOffer':
      return 'book.detail.storyGuide.failed.match'
  }
}

/**
 * One book's story guide status for its page, for anyone who can see the book: someone who may build
 * guides gets the card's actions, anyone else the numbers and the state. Asked for when the
 * page opens, when the server offers story guides at all, and again whenever the `/story-guides`
 * socket says the book changed. While a build is queued or running and the page is visible it is
 * also polled: once a minute while the socket pushes, since another server may be running the job,
 * and otherwise starting at 5 seconds and doubling while nothing changes, up to a minute. Each ask
 * sends the last ETag, so an unchanged status is a `304`. A change heard while the page is hidden
 * is asked for when it is visible again, as is a build in progress. A status that says the server
 * is still reading the file is asked once more after 3 seconds; after that the socket says when the
 * reading is done, and without the socket it is asked again, waiting twice as long each time up to
 * a minute. A paused job is asked about every 30 seconds, socket or not, since the server resumes
 * some pauses by itself; a failed job is final and is not. An ask that failed for a passing reason
 * while nothing else would ask again is repeated, from 5 seconds and doubling up to a minute.
 * Answers for a book the page has since left, and answers older than one already shown, are dropped.
 */
export function useStoryGuideStatus(bookId: MaybeRefOrGetter<number>) {
  const { hasPermission } = usePermissions()
  const { ensureAppInfo, supportsFeature, storyGuides } = useAppInfo()

  const status = ref<StoryGuideStatus | null>(null)
  /** An action on its way to the server; controls wait for it. */
  const pending = ref<StoryGuideServerAction | null>(null)
  /** Shown under a paused job's sentence for a few seconds after Try again found the same cause. */
  const stillTheCase = ref(false)
  /** The first ask for this book has finished, or there was nothing to ask; a null status then means there is none. */
  const answered = ref(false)
  /** The kind of guide the person picked for the next build or rebuild; null leaves what is preselected. */
  const pickedVariant = ref<StoryGuideVariant | null>(null)
  const variant = computed<StoryGuideVariant>(() => pickedVariant.value ?? storyGuideVariantChoice(status.value))

  function chooseVariant(next: StoryGuideVariant | null) {
    pickedVariant.value = next
  }

  const mayBuild = computed(() => hasPermission(Permission.LibraryGenerateStoryGuide))
  const managesSettings = computed(() => hasPermission(Permission.ManageAppSettings))
  const presentation = computed<StoryGuidePresentation>(() =>
    storyGuidePresentation({
      status: status.value,
      bookId: toValue(bookId),
      managesSettings: managesSettings.value,
      stillTheCase: stillTheCase.value,
    }),
  )

  let etag: string | null = null
  let generation = 0
  let mounted = false
  let polling = false
  /** Bumped whenever polling stops, so a poll already waiting on the server cannot carry on as a second loop. */
  let pollToken = 0
  /** The server pushes this book's changes; polling only backs it up. */
  let live = false
  /** A change was heard while the page was hidden. */
  let stale = false
  let unwatch: (() => void) | null = null
  let refreshing = false
  let refreshAgain = false
  /** Asks numbered in order sent, so a slow answer cannot overwrite a newer one. */
  let asked = 0
  let applied = 0
  let pollTimer: ReturnType<typeof setTimeout> | null = null
  let checkingTimer: ReturnType<typeof setTimeout> | null = null
  let stillTheCaseTimer: ReturnType<typeof setTimeout> | null = null
  /** "Checking this book" is asked about once more; after that only while the socket is not pushing. */
  let askedAgain = false
  let checkingWait = STORY_GUIDE_CHECKING_AGAIN_MS
  /** Bumped when an action's answer is shown, so a poll that left before it cannot undo it. */
  let revision = 0
  /** The newest ask failed for a reason that may pass, so what is shown may be out of date. */
  let failed = false
  let failedWait = STORY_GUIDE_FIRST_POLL_MS
  let failedTimer: ReturnType<typeof setTimeout> | null = null

  function pageVisible(): boolean {
    return typeof document === 'undefined' || document.visibilityState !== 'hidden'
  }

  /**
   * Whether asking is worth it: the server advertises story guides, and builds them now or has some built. Someone who cannot build guides only has the ones that exist to see.
   * A server with nothing to offer gets no status calls at all.
   */
  function serverOffersGuides(): boolean {
    if (!supportsFeature('story-guides')) return false
    const info = storyGuides.value
    if (!mayBuild.value) return info === null || info.served
    return info === null || info.building || info.served
  }

  function stopPolling() {
    polling = false
    pollToken += 1
    if (pollTimer) clearTimeout(pollTimer)
    pollTimer = null
  }

  function stopTimers() {
    stopPolling()
    if (failedTimer) clearTimeout(failedTimer)
    failedTimer = null
    if (checkingTimer) {
      clearTimeout(checkingTimer)
      checkingTimer = null
      // It never asked, so the page may ask once more when it is next visible.
      askedAgain = false
      checkingWait = STORY_GUIDE_CHECKING_AGAIN_MS
    }
  }

  function showStillTheCase() {
    if (stillTheCaseTimer) clearTimeout(stillTheCaseTimer)
    stillTheCase.value = true
    stillTheCaseTimer = setTimeout(() => {
      stillTheCaseTimer = null
      stillTheCase.value = false
    }, STORY_GUIDE_STILL_THE_CASE_MS)
  }

  /** Asks the server once, with the last ETag. Returns whether the status changed. */
  async function fetchStatus(current: number): Promise<boolean> {
    const atRevision = revision
    const ask = ++asked
    try {
      const answer = await getStoryGuideStatus(toValue(bookId), null, etag)
      if (current === generation && ask === asked) failed = false
      if (current !== generation || atRevision !== revision || ask < applied) return false
      applied = ask
      if (answer.kind === 'not-modified') return false
      if (answer.kind === 'missing') {
        const changed = status.value !== null
        status.value = null
        etag = null
        return changed
      }
      const changed = JSON.stringify(answer.status) !== JSON.stringify(status.value)
      etag = answer.etag
      status.value = answer.status
      return changed
    } catch (reason) {
      // Offline or refused: the last status stays.
      if (current === generation && ask === asked) failed = !isLastingRefusal(reason)
      return false
    }
  }

  /** Something the server does by itself will change the status. */
  function isMoving(): boolean {
    return isStoryGuideBuilding(status.value) || isPaused()
  }

  function isPaused(): boolean {
    return status.value?.job?.state === 'paused'
  }

  function startPolling(current: number) {
    if (polling) return
    polling = true
    const token = ++pollToken
    const next = (wait: number) => {
      pollTimer = setTimeout(async () => {
        pollTimer = null
        if (token !== pollToken || current !== generation) return
        const changed = await fetchStatus(current)
        if (token !== pollToken || current !== generation) return
        if (!isMoving()) {
          polling = false
          schedule()
          return
        }
        if (isPaused()) next(STORY_GUIDE_PAUSED_POLL_MS)
        else if (live) next(STORY_GUIDE_LONGEST_POLL_MS)
        else next(changed ? STORY_GUIDE_FIRST_POLL_MS : Math.min(wait * 2, STORY_GUIDE_LONGEST_POLL_MS))
      }, wait)
    }
    if (isPaused()) next(STORY_GUIDE_PAUSED_POLL_MS)
    else next(live ? STORY_GUIDE_LONGEST_POLL_MS : STORY_GUIDE_FIRST_POLL_MS)
  }

  /**
   * Asks now, for a pushed change or a page that is visible again. Asks that arrive while one is
   * on its way make one more ask after it, not one each. A fresh answer restarts the poll's wait.
   */
  async function refreshNow(): Promise<void> {
    if (!mounted) return
    if (!pageVisible()) {
      stale = true
      return
    }
    stale = false
    if (refreshing) {
      refreshAgain = true
      return
    }
    refreshing = true
    const current = generation
    try {
      do {
        refreshAgain = false
        await fetchStatus(current)
      } while (refreshAgain && current === generation)
    } finally {
      refreshing = false
    }
    if (current !== generation) return
    stopPolling()
    schedule()
  }

  function stopWatching() {
    unwatch?.()
    unwatch = null
    live = false
  }

  function startWatching(current: number) {
    stopWatching()
    unwatch = watchStoryGuide(toValue(bookId), {
      changed: () => {
        if (current === generation) void refreshNow()
      },
      queueChanged: () => {
        if (current === generation && status.value?.job?.state === 'queued') void refreshNow()
      },
      live: (value) => {
        if (current !== generation) return
        live = value
        // Joining (again) catches up on anything missed; losing the push hands back to quick polling.
        if (value) void refreshNow()
        else {
          stopPolling()
          schedule()
        }
      },
    })
  }

  function schedule() {
    if (!mounted || !pageVisible()) return
    const current = generation
    if (isMoving()) startPolling(current)
    else stopPolling()
    if (!isStoryGuideChecking(status.value)) checkingWait = STORY_GUIDE_CHECKING_AGAIN_MS
    else if (!checkingTimer && (!askedAgain || !live)) {
      const wait = checkingWait
      askedAgain = true
      checkingWait = Math.min(wait * 2, STORY_GUIDE_LONGEST_POLL_MS)
      checkingTimer = setTimeout(async () => {
        checkingTimer = null
        if (current !== generation || !pageVisible()) return
        await fetchStatus(current)
        if (current === generation) schedule()
      }, wait)
    }
    if (!failed) {
      failedWait = STORY_GUIDE_FIRST_POLL_MS
      if (failedTimer) clearTimeout(failedTimer)
      failedTimer = null
    } else if (!polling && !checkingTimer && !failedTimer) {
      const wait = failedWait
      failedWait = Math.min(wait * 2, STORY_GUIDE_LONGEST_POLL_MS)
      failedTimer = setTimeout(async () => {
        failedTimer = null
        if (current !== generation || !pageVisible()) return
        await fetchStatus(current)
        if (current === generation) schedule()
      }, wait)
    }
  }

  async function load() {
    generation += 1
    const current = generation
    stopTimers()
    stopWatching()
    stale = false
    failed = false
    failedWait = STORY_GUIDE_FIRST_POLL_MS
    status.value = null
    etag = null
    askedAgain = false
    checkingWait = STORY_GUIDE_CHECKING_AGAIN_MS
    pending.value = null
    stillTheCase.value = false
    answered.value = false
    pickedVariant.value = null
    await ensureAppInfo()
    if (current !== generation) return
    if (!serverOffersGuides()) {
      answered.value = true
      return
    }
    await fetchStatus(current)
    if (current !== generation) return
    answered.value = true
    startWatching(current)
    schedule()
  }

  /** Sends an action and shows the status it answers with. `fixes` and `copies` are for delete. */
  async function perform(
    action: StoryGuideServerAction,
    fixes: StoryGuideFixesChoice = 'keep',
    copies: StoryGuideCopiesChoice = 'all',
  ): Promise<void> {
    const before = status.value
    if (!before || pending.value) return
    const current = generation
    const id = toValue(bookId)
    const fileId = before.fileId
    pending.value = action
    try {
      let next: StoryGuideStatus
      let sent: StoryGuideVariant | undefined
      switch (action) {
        case 'build':
        case 'rebuild':
          // The server never goes by its own suggestion, so one left as preselected is sent like a pick.
          sent = pickedVariant.value ?? status.value?.variant?.suggested
          next = sent ? await buildStoryGuide(id, fileId, action, sent) : await buildStoryGuide(id, fileId, action)
          break
        case 'update':
          next = await buildStoryGuide(id, fileId, action)
          break
        case 'retry':
        case 'keepBuilding':
        case 'resume':
          next = await retryStoryGuide(id, fileId)
          break
        case 'cancelBuild':
        case 'dismiss':
          next = await cancelStoryGuide(id, fileId)
          break
        case 'delete':
          next = await deleteStoryGuide(id, fileId, fixes, copies)
          break
        case 'useOffer':
        case 'skipOffer':
          next = await matchStoryGuide(id, fileId, action === 'useOffer')
          break
      }
      if (current !== generation) return
      revision += 1
      pickedVariant.value = null
      // The answer is newer than any ETag held; the next poll asks afresh.
      etag = null
      status.value = next
      // A wait chosen for the status before the action, a paused job's above all, is too long for the one after it.
      stopPolling()
      if (action === 'retry' && before.job?.state === 'paused' && next.job?.state === 'paused' && before.job.reason === next.job.reason) {
        showStillTheCase()
      }
      schedule()
    } catch (reason) {
      if (current !== generation) return
      toast.error(errorMessage(reason, failureKey(action)))
      // Someone else may have moved the build on, or the permission may be gone: ask again.
      await fetchStatus(current)
      if (current === generation) schedule()
    } finally {
      if (current === generation) pending.value = null
    }
  }

  function handleVisibilityChange() {
    if (!pageVisible()) stopTimers()
    else if (stale || failed || isMoving()) void refreshNow()
    else schedule()
  }

  onMounted(() => {
    mounted = true
    document.addEventListener('visibilitychange', handleVisibilityChange)
    void load()
  })

  watch(
    () => toValue(bookId),
    () => {
      if (mounted) void load()
    },
  )

  onBeforeUnmount(() => {
    mounted = false
    generation += 1
    stopTimers()
    stopWatching()
    if (stillTheCaseTimer) clearTimeout(stillTheCaseTimer)
    document.removeEventListener('visibilitychange', handleVisibilityChange)
  })

  /** What someone who cannot build guides sees; null for someone who can, who has the presentation. */
  const reader = computed(() => storyGuideReaderView(status.value))

  return { status, presentation, reader, pending, answered, variant, chooseVariant, perform, reload: load, refresh: refreshNow }
}
