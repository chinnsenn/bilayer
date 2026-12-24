<script setup lang="ts">
withDefaults(
  defineProps<{
    store: "safari" | "chrome" | "firefox";
    size?: number;
  }>(),
  { size: 18 },
);
</script>

<template>
  <svg
    v-if="store === 'safari'"
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="none"
    aria-hidden="true"
    class="store-badge-icon"
  >
    <circle cx="12" cy="12" r="9.4" fill="#0A84FF" stroke="currentColor" stroke-opacity="0.28" stroke-width="1.2" />
    <circle cx="12" cy="12" r="7.2" stroke="#FFFFFF" stroke-opacity="0.34" stroke-width="0.9" stroke-dasharray="1.4 2.35" />
    <path d="M16.4 7.6L13.5 13.5L10.5 10.5L16.4 7.6Z" fill="#FF453A" />
    <path d="M7.6 16.4L10.5 10.5L13.5 13.5L7.6 16.4Z" fill="#FFFFFF" />
    <circle cx="12" cy="12" r="1.1" fill="#182334" fill-opacity="0.35" />
  </svg>

  <svg
    v-else-if="store === 'chrome'"
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="none"
    aria-hidden="true"
    class="store-badge-icon"
  >
    <path
      d="M8.5 6.5V5.4A3.5 3.5 0 0 1 12 2a3.5 3.5 0 0 1 3.5 3.4v1.1"
      stroke="currentColor"
      stroke-opacity="0.52"
      stroke-width="1.6"
      stroke-linecap="round"
    />
    <rect
      x="3.5"
      y="6.2"
      width="17"
      height="15.3"
      rx="3.4"
      fill="currentColor"
      fill-opacity="0.06"
      stroke="currentColor"
      stroke-opacity="0.22"
      stroke-width="1.2"
    />
    <path d="M12 9.2a4.6 4.6 0 0 1 4 2.3H12a2.3 2.3 0 0 0-2 1.15L8.02 9.95A4.6 4.6 0 0 1 12 9.2Z" fill="#EA4335" />
    <path d="M16 11.5a4.6 4.6 0 0 1-4 6.9l2-3.45a2.3 2.3 0 0 0-2-3.45h4Z" fill="#FBBC04" />
    <path d="M12 18.4a4.6 4.6 0 0 1-3.98-6.9l2 3.45a2.3 2.3 0 0 0 3.98 0L12 18.4Z" fill="#34A853" />
    <circle cx="12" cy="13.8" r="2.2" fill="#4285F4" stroke="#ffffff" stroke-width="0.9" />
  </svg>

  <svg
    v-else
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="none"
    aria-hidden="true"
    class="store-badge-icon"
  >
    <circle cx="12" cy="12" r="6.4" fill="#4A64E8" fill-opacity="0.88" />
    <path
      d="M17.9 5.6c1.9 1.7 3.1 4.2 3.1 6.9a9 9 0 0 1-17.9 1.1c-.2-1.8.2-3.5 1.1-5-.1 1.4.4 2.7 1.4 3.6a5.4 5.4 0 0 0 6.8 2.9 5.2 5.2 0 0 0 3.3-5.6c-.2-1.6-1-3-2.2-3.9 1.4.3 2.8.8 4.4 0Z"
      fill="#F4935C"
    />
    <path
      d="M15.8 3.9a8.7 8.7 0 0 1 5.1 7.6 7.5 7.5 0 0 1-7.4 8.5 7.8 7.8 0 0 1-6.9-4.1 6 6 0 0 0 6.3 1.4 5.6 5.6 0 0 0 3.7-5.8c-.1-2.3-1.4-4.1-3.1-5 .8-.4 1.6-1.4 2.3-2.6Z"
      fill="#D45230"
    />
    <circle cx="10.8" cy="11.4" r="3" fill="#FFD67C" fill-opacity="0.85" />
  </svg>
</template>

<style scoped>
.store-badge-icon {
  display: block;
  flex-shrink: 0;
}
</style>
