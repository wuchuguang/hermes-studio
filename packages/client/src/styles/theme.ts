import { resolveAppearance, THEME_FONTS } from './theme-appearance'
import type { GlobalThemeOverrides } from 'naive-ui'
import {
  mixHex,
  resolveThemeCustomization,
  toRgbComponents,
  type ThemeCustomization,
} from './theme-customization'

export const lightThemeOverrides: GlobalThemeOverrides = {
  common: {
    primaryColor: '#0f6e6b',
    primaryColorHover: '#0b5552',
    primaryColorPressed: '#084240',
    primaryColorSuppl: '#0f6e6b',
    bodyColor: '#f3efe7',
    cardColor: '#fffcf8',
    modalColor: '#fffcf8',
    popoverColor: '#fffcf8',
    tableColor: '#fffcf8',
    inputColor: '#fffcf8',
    actionColor: '#e7e0d4',
    textColorBase: '#1c1915',
    textColor1: '#1c1915',
    textColor2: '#5c564c',
    textColor3: '#8a8175',
    dividerColor: '#e3d9c8',
    borderColor: '#e3d9c8',
    hoverColor: 'rgba(28, 25, 21, 0.05)',
    borderRadius: '16px',
    borderRadiusSmall: '10px',
    fontSize: '14px',
    fontSizeMedium: '14px',
    heightMedium: '36px',
    fontFamily: 'Inter, system-ui, -apple-system, sans-serif',
    fontFamilyMono: 'JetBrains Mono, Fira Code, Consolas, monospace',
  },
  Layout: {
    color: '#f3efe7',
    siderColor: '#ebe4d8',
    headerColor: '#f3efe7',
  },
  Menu: {
    itemTextColorActive: '#0f6e6b',
    itemTextColorActiveHover: '#0b5552',
    itemTextColorChildActive: '#0f6e6b',
    itemIconColorActive: '#0f6e6b',
    itemIconColorActiveHover: '#0b5552',
    itemColorActive: 'rgba(15, 110, 107, 0.12)',
    itemColorActiveHover: 'rgba(15, 110, 107, 0.18)',
    arrowColorActive: '#0f6e6b',
  },
  Button: {
    textColorPrimary: '#ffffff',
    colorPrimary: '#0f6e6b',
    colorHoverPrimary: '#0b5552',
    colorPressedPrimary: '#084240',
  },
  Input: {
    color: '#fffcf8',
    colorFocus: '#fffcf8',
    border: '1px solid #e3d9c8',
    borderHover: '1px solid #6d908d',
    borderFocus: '1px solid #0f6e6b',
    borderDisabled: '1px solid #eee6d8',
    groupLabelBorder: '1px solid #e3d9c8',
    placeholderColor: '#8a8175',
    caretColor: '#1c1915',
  },
  InternalSelection: {
    border: '1px solid #e3d9c8',
    borderHover: '1px solid #6d908d',
    borderActive: '1px solid #0f6e6b',
    borderFocus: '1px solid #0f6e6b',
  },
  Card: {
    color: '#fffcf8',
    borderColor: '#e3d9c8',
  },
  Modal: {
    color: '#fffcf8',
  },
  Drawer: {
    color: 'var(--bg-main-surface)',
    borderRadius: '0px',
    closeBorderRadius: '5px',
    closeColorHover: 'transparent',
    closeColorPressed: 'transparent',
  },
  Tag: {
    borderRadius: '10px',
  },
}

export const darkThemeOverrides: GlobalThemeOverrides = {
  common: {
    primaryColor: '#7dcec6',
    primaryColorHover: '#a7e4de',
    primaryColorPressed: '#d4f4f1',
    primaryColorSuppl: '#7dcec6',
    bodyColor: '#141210',
    cardColor: '#242019',
    modalColor: '#242019',
    popoverColor: '#242019',
    tableColor: '#242019',
    inputColor: '#242019',
    actionColor: '#1e1b17',
    textColorBase: '#f4efe6',
    textColor1: '#f4efe6',
    textColor2: '#c4b8a8',
    textColor3: '#8f8578',
    dividerColor: '#3c352c',
    borderColor: '#3c352c',
    hoverColor: 'rgba(244, 239, 230, 0.06)',
    borderRadius: '16px',
    borderRadiusSmall: '10px',
    fontSize: '14px',
    fontSizeMedium: '14px',
    heightMedium: '36px',
    fontFamily: 'Inter, system-ui, -apple-system, sans-serif',
    fontFamilyMono: 'JetBrains Mono, Fira Code, Consolas, monospace',
  },
  Layout: {
    color: '#141210',
    siderColor: '#1a1714',
    headerColor: '#141210',
  },
  Menu: {
    itemTextColorActive: '#7dcec6',
    itemTextColorActiveHover: '#a7e4de',
    itemTextColorChildActive: '#7dcec6',
    itemIconColorActive: '#7dcec6',
    itemIconColorActiveHover: '#a7e4de',
    itemColorActive: 'rgba(125, 206, 198, 0.16)',
    itemColorActiveHover: 'rgba(125, 206, 198, 0.24)',
    arrowColorActive: '#7dcec6',
  },
  Button: {
    textColorPrimary: '#10211f',
    colorPrimary: '#7dcec6',
    colorHoverPrimary: '#a7e4de',
    colorPressedPrimary: '#d4f4f1',
  },
  Input: {
    color: '#242019',
    colorFocus: '#242019',
    border: '1px solid #3c352c',
    borderHover: '1px solid #5f8f8a',
    borderFocus: '1px solid #7dcec6',
    borderDisabled: '1px solid #312c25',
    groupLabelBorder: '1px solid #3c352c',
    placeholderColor: '#8f8578',
    caretColor: '#f4efe6',
  },
  InternalSelection: {
    border: '1px solid #3c352c',
    borderHover: '1px solid #5f8f8a',
    borderActive: '1px solid #7dcec6',
    borderFocus: '1px solid #7dcec6',
  },
  Card: {
    color: '#242019',
    borderColor: '#3c352c',
  },
  Modal: {
    color: '#242019',
  },
  Drawer: {
    color: 'var(--bg-main-surface)',
    borderRadius: '0px',
    closeBorderRadius: '5px',
    closeColorHover: 'transparent',
    closeColorPressed: 'transparent',
  },
  Tag: {
    borderRadius: '10px',
  },
  Switch: {
    railColor: '#3c352c',
    railColorActive: '#7dcec6',
    loadingColor: '#7dcec6',
    opacityDisabled: 0.4,
  },
}

export function getThemeOverrides(
  isDark: boolean,
  isComic?: boolean,
  customization?: ThemeCustomization,
  hasCustomBackground = false,
): GlobalThemeOverrides {
  const base = isDark ? darkThemeOverrides : lightThemeOverrides
  if (!isComic && !customization && !hasCustomBackground) return base
  const comicFont = "'Comic Neue', 'ZCOOL KuaiLe', 'Zen Maru Gothic', 'Gaegu', cursive, sans-serif"
  const custom = customization ? resolveThemeCustomization(customization, isDark) : null
  const common = {
    ...base.common!,
    ...(isComic ? { fontFamily: comicFont } : {}),
    ...(custom ? {
      fontSize: `${custom.fontSize}px`,
      fontSizeMedium: `${custom.fontSize}px`,
    } : {}),
    ...(custom?.textPrimary ? {
      textColorBase: custom.textPrimary,
      textColor1: custom.textPrimary,
      textColor2: custom.textSecondary,
      textColor3: custom.textMuted,
    } : {}),
    ...(custom?.accentPrimary ? {
      primaryColor: custom.accentPrimary,
      primaryColorHover: custom.accentHover,
      primaryColorPressed: custom.accentHover,
      primaryColorSuppl: custom.accentPrimary,
    } : {}),
  }
  const input = custom?.textPrimary || custom?.accentPrimary
    ? {
        ...base.Input,
        ...(custom?.textPrimary ? {
          textColor: custom.textPrimary,
          placeholderColor: custom.textMuted,
          caretColor: custom.textPrimary,
        } : {}),
        ...(custom?.accentPrimary && custom.accentPrimaryRgb ? {
          border: `1px solid rgba(${custom.accentPrimaryRgb}, 0.18)`,
          borderHover: `1px solid rgba(${custom.accentPrimaryRgb}, 0.32)`,
          borderFocus: `1px solid ${custom.accentPrimary}`,
          groupLabelBorder: `1px solid rgba(${custom.accentPrimaryRgb}, 0.18)`,
        } : {}),
      }
    : null
  const internalSelection = custom?.textPrimary || custom?.accentPrimary
    ? {
        ...base.InternalSelection,
        ...(custom?.textPrimary ? {
          textColor: custom.textPrimary,
          placeholderColor: custom.textMuted,
          placeholderColorDisabled: custom.textMuted,
          caretColor: custom.textPrimary,
        } : {}),
        ...(custom?.accentPrimary && custom.accentPrimaryRgb ? {
          border: `1px solid rgba(${custom.accentPrimaryRgb}, 0.18)`,
          borderHover: `1px solid rgba(${custom.accentPrimaryRgb}, 0.32)`,
          borderActive: `1px solid ${custom.accentPrimary}`,
          borderFocus: `1px solid ${custom.accentPrimary}`,
          boxShadowActive: `0 0 0 2px rgba(${custom.accentPrimaryRgb}, 0.2)`,
          boxShadowFocus: `0 0 0 2px rgba(${custom.accentPrimaryRgb}, 0.2)`,
          loadingColor: custom.accentPrimary,
        } : {}),
      }
    : null

  const result: GlobalThemeOverrides = {
    ...base,
    common,
    ...(input ? { Input: input } : {}),
    ...(internalSelection ? { InternalSelection: internalSelection } : {}),
    ...(custom?.accentPrimary ? {
      Button: {
        ...base.Button,
        textColorPrimary: custom.textOnAccent,
        colorPrimary: custom.accentPrimary,
        colorHoverPrimary: custom.accentHover,
        colorPressedPrimary: custom.accentHover,
      },
      Switch: {
        ...base.Switch,
        railColorActive: custom.accentPrimary,
        loadingColor: custom.accentPrimary,
        boxShadowFocus: custom.accentPrimaryRgb
          ? `0 0 0 2px rgba(${custom.accentPrimaryRgb}, 0.3)`
          : base.Switch?.boxShadowFocus,
      },
    } : {}),
  }
  const resolved = resolveAppearance(customization || { fontSize: 14, textColor: null, accentColor: null }, isDark, isComic)
  const global = resolved.appearance.global
  if (custom?.textPrimary || custom?.accentPrimary) {
    result.Menu = {
      ...result.Menu,
      itemTextColorActive: resolved.accent,
      itemTextColorActiveHover: resolved.accent,
      itemTextColorChildActive: resolved.accent,
      itemIconColorActive: resolved.accent,
      itemIconColorActiveHover: resolved.accent,
      arrowColorActive: resolved.accent,
    }
  }
  result.common = {
    ...result.common,
    ...(custom ? {
      fontSizeMini: `${custom.fontSize * 12 / 14}px`,
      fontSizeTiny: `${custom.fontSize * 12 / 14}px`,
      fontSizeSmall: `${custom.fontSize * 14 / 14}px`,
      fontSizeLarge: `${custom.fontSize * 15 / 14}px`,
      fontSizeHuge: `${custom.fontSize * 16 / 14}px`,
    } : {}),
    ...(global.backgroundColor ? {
      bodyColor: resolved.background, cardColor: resolved.card, modalColor: resolved.card,
      popoverColor: resolved.card, inputColor: resolved.card, tableColor: resolved.card,
      actionColor: resolved.variables['--bg-secondary'],
    } : {}),
    ...(global.secondaryTextColor ? { textColor2: global.secondaryTextColor } : {}),
    ...(global.mutedTextColor ? { textColor3: global.mutedTextColor, placeholderColor: global.mutedTextColor } : {}),
    ...(global.borderColor || global.opacity !== undefined ? {
      borderColor: resolved.variables['--theme-global-border'], dividerColor: resolved.variables['--theme-global-border'],
    } : {}),
    ...(global.radius !== undefined ? { borderRadius: `${global.radius}px`, borderRadiusSmall: `${global.radius * 0.75}px` } : {}),
    ...(global.fontFamily ? { fontFamily: THEME_FONTS[global.fontFamily] } : {}),
    ...(global.controlHeight !== undefined ? {
      heightMedium: `${global.controlHeight}px`, heightSmall: `${global.controlHeight - 4}px`,
      heightLarge: `${global.controlHeight + 4}px`, heightTiny: `${global.controlHeight - 8}px`,
    } : {}),
    ...(global.lineHeight !== undefined ? { lineHeight: String(global.lineHeight) } : {}),
  }
  const surface = (region: 'card' | 'input' | 'overlay') => {
    const prefix = `--theme-${region}`
    return {
      ...(resolved.variables[`${prefix}-bg`] ? { color: resolved.variables[`${prefix}-bg`] } : {}),
      ...(resolved.variables[`${prefix}-radius`] ? { borderRadius: resolved.variables[`${prefix}-radius`] } : {}),
      ...(resolved.variables[`${prefix}-border`] ? { borderColor: resolved.variables[`${prefix}-border`] } : {}),
      ...(resolved.variables[`${prefix}-shadow`] ? { boxShadow: resolved.variables[`${prefix}-shadow`] } : {}),
    }
  }
  result.Card = { ...result.Card, ...surface('card') }
  const cardSurface = surface('card')
  const cardBackground = cardSurface.color || (hasCustomBackground ? 'rgba(var(--bg-card-rgb), 0.72)' : undefined)
  result.Tag = {
    ...result.Tag,
    // Default tags have separate fills for bordered and borderless variants.
    // Leave semantic and checkable-state colors to Naive UI.
    ...(cardBackground ? { color: cardBackground, colorBordered: cardBackground } : {}),
    ...(cardSurface.borderColor || global.borderWidth !== undefined ? {
      border: `${global.borderWidth ?? 1}px solid ${cardSurface.borderColor || resolved.border}`,
    } : {}),
  }
  result.Descriptions = {
    ...result.Descriptions,
    ...(cardBackground ? {
      tdColor: cardBackground, tdColorModal: cardBackground, tdColorPopover: cardBackground,
      // The wrapper owns the surface; headers add only a translucent tint.
      thColor: 'rgba(var(--text-primary-rgb), 0.04)',
      thColorModal: 'rgba(var(--text-primary-rgb), 0.04)',
      thColorPopover: 'rgba(var(--text-primary-rgb), 0.04)',
    } : {}),
    ...(cardSurface.borderRadius ? { borderRadius: cardSurface.borderRadius } : {}),
    ...(cardSurface.borderColor ? {
      borderColor: cardSurface.borderColor,
      borderColorModal: cardSurface.borderColor,
      borderColorPopover: cardSurface.borderColor,
    } : {}),
  }
  // Naive composites table states into opaque colors. Paint the surface once on
  // the wrapper and let cells add only a state tint, including in modal/popover tables.
  const tableSurface = {
    ...(cardBackground ? {
      tdColor: 'transparent', tdColorModal: 'transparent', tdColorPopover: 'transparent',
      thColor: 'rgba(var(--text-primary-rgb), 0.04)',
      thColorModal: 'rgba(var(--text-primary-rgb), 0.04)',
      thColorPopover: 'rgba(var(--text-primary-rgb), 0.04)',
      tdColorStriped: 'rgba(var(--text-primary-rgb), 0.025)',
      tdColorStripedModal: 'rgba(var(--text-primary-rgb), 0.025)',
      tdColorStripedPopover: 'rgba(var(--text-primary-rgb), 0.025)',
    } : {}),
    ...(cardSurface.borderRadius ? { borderRadius: cardSurface.borderRadius } : {}),
    ...(cardSurface.borderColor ? {
      borderColor: cardSurface.borderColor, borderColorModal: cardSurface.borderColor,
      borderColorPopover: cardSurface.borderColor,
    } : {}),
  }
  result.Table = { ...result.Table, ...tableSurface }
  result.DataTable = { ...result.DataTable, ...tableSurface,
    ...(cardBackground ? {
      tdColorHover: 'rgba(var(--text-primary-rgb), 0.08)',
      tdColorHoverModal: 'rgba(var(--text-primary-rgb), 0.08)',
      tdColorHoverPopover: 'rgba(var(--text-primary-rgb), 0.08)',
      tdColorSorting: 'rgba(var(--text-primary-rgb), 0.04)',
      tdColorSortingModal: 'rgba(var(--text-primary-rgb), 0.04)',
      tdColorSortingPopover: 'rgba(var(--text-primary-rgb), 0.04)',
      thColorHover: 'rgba(var(--text-primary-rgb), 0.08)',
      thColorHoverModal: 'rgba(var(--text-primary-rgb), 0.08)',
      thColorHoverPopover: 'rgba(var(--text-primary-rgb), 0.08)',
      thColorSorting: 'rgba(var(--text-primary-rgb), 0.08)',
      thColorSortingModal: 'rgba(var(--text-primary-rgb), 0.08)',
      thColorSortingPopover: 'rgba(var(--text-primary-rgb), 0.08)',
    } : {}),
    ...(cardSurface.borderColor ? { actionDividerColor: cardSurface.borderColor } : {}),
  }
  result.Modal = { ...result.Modal, ...surface('overlay') }
  result.Drawer = { ...result.Drawer, ...surface('overlay'), borderRadius: '0px' }
  // Popover is also Tooltip's peer. Scope its surface to non-tooltip DOM nodes
  // in _theme-surfaces.scss so inverted tooltip colors remain readable.
  result.Dropdown = { ...result.Dropdown, ...surface('overlay') }
  result.Dialog = { ...result.Dialog, ...surface('overlay') }
  result.Notification = { ...result.Notification, ...surface('overlay') }
  const overlayBorder = resolved.variables['--theme-overlay-border']
  if (overlayBorder) {
    const border = `${global.borderWidth ?? 1}px solid ${overlayBorder}`
    result.Drawer = { ...result.Drawer, headerBorderBottom: border, footerBorderTop: border }
    result.Popover = { ...result.Popover, dividerColor: overlayBorder }
    result.Dropdown = { ...result.Dropdown, dividerColor: overlayBorder }
    result.Dialog = { ...result.Dialog, border }
  }
  result.Input = { ...result.Input, ...surface('input'),
    ...(resolved.variables['--theme-input-bg'] ? { colorFocus: resolved.variables['--theme-input-bg'] } : {}),
    ...(global.mutedTextColor ? { placeholderColor: global.mutedTextColor } : {}),
  }
  result.InternalSelection = { ...result.InternalSelection, ...surface('input'),
    ...(resolved.variables['--theme-input-bg'] ? {
      colorActive: resolved.variables['--theme-input-bg'],
      colorFocus: resolved.variables['--theme-input-bg'],
    } : {}),
  }
  if (hasCustomBackground || resolved.variables['--theme-input-bg']) {
    const opacity = resolved.regions.input.opacity ?? (resolved.variables['--theme-input-bg'] ? 1 : 0.72)
    // Tint the inactive track so its white thumb remains visible on light fills.
    const neutral = mixHex(resolved.text, resolved.regions.input.backgroundColor, 0.12)
    result.Switch = {
      ...result.Switch,
      railColor: `rgba(${toRgbComponents(neutral)}, ${opacity})`,
      railColorActive: `rgba(${toRgbComponents(resolved.accent)}, ${opacity})`,
    }
  }
  if (global.borderWidth !== undefined || resolved.variables['--theme-input-border']) {
    const width = global.borderWidth ?? 1
    const border = `${width}px solid ${resolved.variables['--theme-input-border'] || resolved.regions.input.borderColor}`
    const activeBorder = `${width}px solid ${resolved.accent}`
    result.Input = { ...result.Input, border, borderHover: border, borderDisabled: border, borderFocus: activeBorder, groupLabelBorder: border }
    result.InternalSelection = { ...result.InternalSelection, border, borderHover: border, borderActive: activeBorder, borderFocus: activeBorder }
  }
  if (global.radius !== undefined) result.Tag = { ...result.Tag, borderRadius: `${global.radius * 0.75}px` }
  if (global.backgroundColor) result.Layout = { ...result.Layout, color: resolved.background, siderColor: resolved.background, headerColor: resolved.background }
  return result
}
