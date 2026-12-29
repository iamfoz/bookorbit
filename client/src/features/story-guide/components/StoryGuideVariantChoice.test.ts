import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import type { StoryGuideVariant } from '@bookorbit/types'

import StoryGuideVariantChoice from './StoryGuideVariantChoice.vue'

function mountChoice(modelValue: StoryGuideVariant, disabled = false) {
  return mount(StoryGuideVariantChoice, { props: { modelValue, disabled } })
}

function checked(wrapper: ReturnType<typeof mountChoice>): string[] {
  return wrapper
    .findAll<HTMLInputElement>('input[type="radio"]')
    .filter((input) => input.element.checked)
    .map((input) => input.element.value)
}

describe('StoryGuideVariantChoice', () => {
  it('offers Story and Non-fiction as one named group, with the given one picked', () => {
    const wrapper = mountChoice('fiction')
    expect(wrapper.get('legend').text()).toBe('Kind of book')
    expect(wrapper.findAll('label').map((label) => label.text())).toEqual(['Story', 'Non-fiction'])
    const names = wrapper.findAll('input').map((input) => input.attributes('name'))
    expect(new Set(names).size).toBe(1)
    expect(names[0]).toBeTruthy()
    expect(checked(wrapper)).toEqual(['fiction'])
    expect(checked(mountChoice('nonfiction'))).toEqual(['nonfiction'])
  })

  it('says what each kind of guide holds', async () => {
    const wrapper = mountChoice('fiction')
    expect(wrapper.get('[data-testid="story-guide-variant-hint"]').text()).toBe('Characters, places and what happens in each chapter.')
    await wrapper.setProps({ modelValue: 'nonfiction' })
    expect(wrapper.get('[data-testid="story-guide-variant-hint"]').text()).toBe('Key terms, people and works, and the argument of each chapter.')
  })

  it('reports a pick and leaves the choice to its parent', async () => {
    const wrapper = mountChoice('fiction')
    await wrapper.get('[data-variant="nonfiction"]').setValue(true)
    expect(wrapper.emitted('update:modelValue')).toEqual([['nonfiction']])
    await wrapper.setProps({ modelValue: 'nonfiction' })
    await wrapper.get('[data-variant="fiction"]').setValue(true)
    expect(wrapper.emitted('update:modelValue')).toEqual([['nonfiction'], ['fiction']])
  })

  it('takes no pick while a request is on its way', () => {
    const wrapper = mountChoice('fiction', true)
    expect(wrapper.get('fieldset').attributes('disabled')).toBeDefined()
  })
})
