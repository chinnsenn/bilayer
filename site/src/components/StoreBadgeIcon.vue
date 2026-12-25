<script setup lang="ts">
withDefaults(
  defineProps<{
    store: "safari" | "chrome" | "edge" | "firefox";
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
    v-else-if="store === 'edge'"
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="none"
    aria-hidden="true"
    class="store-badge-icon"
  >
    <path
      d="M21.05 16.95c-.86.45-1.88.7-2.98.7-3.48 0-6.51-2.54-6.51-5.86 0-.96.26-1.86.72-2.64-1.88.14-3.6.96-4.78 2.28-1.15 1.29-1.78 2.97-1.78 4.74 0 3.74 2.86 6.83 6.88 6.83 3.49 0 6.53-1.84 8.06-4.63a.92.92 0 0 0-.61-1.42Z"
      fill="#0078D4"
    />
    <path
      d="M11.6 22.96c-3.95-.2-7.18-3.03-7.66-6.95-.25-2.06.28-4.08 1.48-5.73 1.42-1.95 3.63-3.17 6.13-3.35-.73.84-1.19 1.92-1.24 3.12-.08 2.02.93 3.92 2.66 4.97.86.52 1.85.81 2.89.84-.98 1.07-2.32 1.77-3.83 1.91a5.42 5.42 0 0 1-4.88-2.25 4.86 4.86 0 0 0 4.45 7.44Z"
      fill="#1490DF"
    />
    <path
      d="M2.28 11.45C2.58 6.18 6.94 2 12.28 2c5.26 0 9.57 4.08 9.93 9.25a2.88 2.88 0 0 1-2.87 3.09c-1.87 0-3.32-1.35-3.32-3.07 0-2.04-1.66-3.7-3.72-3.7-2.06 0-3.74 1.65-3.78 3.7a7.3 7.3 0 0 0-3.06 2.83c-.12-.84-.22-1.74-.18-2.65Z"
      fill="#35C1F1"
    />
    <path
      d="M12.28 2c4.42 0 8.17 2.87 9.48 6.85a4.6 4.6 0 0 0-3.33-1.42c-1.14 0-2.18.42-2.97 1.11a3.78 3.78 0 0 0-3.18-1.74c-2.63 0-4.78 2.07-4.96 4.66-.48-.12-.96-.18-1.46-.18-1.26 0-2.45.32-3.51.89C2.63 6.53 6.98 2 12.28 2Z"
      fill="#42E8B5"
      fill-opacity="0.72"
    />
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
