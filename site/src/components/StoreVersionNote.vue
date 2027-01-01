<script setup lang="ts">
// [INPUT]: 依赖 lib/storeStatus.ts 生成的版本说明。
// [OUTPUT]: 提供商店按钮下的「可安装」与「审核中」版本。没有内容时不占位置。
// [POS]: 首屏与安装卡片共用的商店版本说明。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
defineProps<{ notes: readonly string[] }>();
</script>

<template>
  <p v-if="notes.length > 0" class="store-version-note">
    <span class="store-version-items">
      <span v-for="(note, index) in notes" :key="index" class="store-version-item">{{ note }}</span>
    </span>
  </p>
</template>
