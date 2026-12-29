<script setup lang="ts">
import { computed, useId } from 'vue'
import { useI18n } from 'vue-i18n'
import { STORY_GUIDE_VARIANTS, type StoryGuideVariant } from '@bookorbit/types'

const props = defineProps<{ modelValue: StoryGuideVariant; disabled?: boolean }>()
const emit = defineEmits<{ 'update:modelValue': [variant: StoryGuideVariant] }>()

const { t } = useI18n()
const name = useId()

const options = computed(() => [
  { value: 'fiction' as const, label: t('book.detail.storyGuide.variant.story') },
  { value: 'nonfiction' as const, label: t('book.detail.storyGuide.variant.nonFiction') },
])
const hint = computed(() =>
  props.modelValue === 'nonfiction' ? t('book.detail.storyGuide.variant.nonFictionHint') : t('book.detail.storyGuide.variant.storyHint'),
)

function handleChange(event: Event) {
  const value = event.target instanceof HTMLInputElement ? event.target.value : null
  const picked = STORY_GUIDE_VARIANTS.find((variant) => variant === value)
  if (picked) emit('update:modelValue', picked)
}
</script>

<template>
  <fieldset class="mt-4 min-w-0" data-testid="story-guide-variant" :disabled="disabled">
    <legend class="text-sm font-medium text-foreground">{{ t('book.detail.storyGuide.variant.label') }}</legend>
    <div class="mt-2 grid grid-cols-2 gap-2">
      <label
        v-for="option in options"
        :key="option.value"
        class="flex cursor-pointer items-center justify-center rounded-md border border-border px-3 py-2 text-center text-sm text-foreground transition-colors has-[:checked]:border-primary has-[:checked]:bg-primary/10 has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-60 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring"
      >
        <input
          type="radio"
          class="sr-only"
          :name="name"
          :value="option.value"
          :checked="modelValue === option.value"
          :data-variant="option.value"
          @change="handleChange"
        />
        {{ option.label }}
      </label>
    </div>
    <p class="mt-2 text-xs text-muted-foreground" data-testid="story-guide-variant-hint">{{ hint }}</p>
  </fieldset>
</template>
