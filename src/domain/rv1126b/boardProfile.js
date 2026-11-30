import { TOOLCHAINS, normalizeBoardContract } from '../../context/boardContract'

export const auraBoard = normalizeBoardContract({
  id: 'rv1126b-aura',
  name: 'Luckfox Aura',
  chip: 'RV1126B',
  description: '640 × 480 触摸屏，480 × 360 应用画布，ADC 按键和 ALSA 音频',
  toolchain: TOOLCHAINS.LINUX_KIOSK,
  framework: 'Debian Linux / Chromium',
  capabilities: ['display', 'audio', 'network', 'sensor'],
  buildSystemPrompt: () => 'Target Luckfox Aura rv1126b-aura. Build a 480x360 kiosk web application. Read hardware state from /api/status and use the runtime key events.',
})
