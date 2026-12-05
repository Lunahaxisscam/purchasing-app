import React from 'react'
import styles from './ui.module.css'
import { Icon } from './icons'

const TONE_CLASS = {
  ok: styles.badgeOk,
  warn: styles.badgeWarn,
  danger: styles.badgeDanger,
  info: styles.badgeInfo,
  neutral: styles.badgeNeutral,
  sage: styles.badgeSage
}

const DEFAULT_ICON_FOR_TONE = {
  ok: 'check',
  warn: 'clock',
  danger: 'close',
  info: 'info',
  neutral: 'dot',
  sage: 'check'
}

export const STATUS_META = Object.freeze({
  DONE: { tone: 'ok', icon: 'check' },
  SELESAI: { tone: 'ok', icon: 'check' },
  LUNAS: { tone: 'ok', icon: 'check' },
  TERBAYAR: { tone: 'ok', icon: 'check' },
  PAID: { tone: 'ok', icon: 'check' },
  APPROVED: { tone: 'ok', icon: 'check' },
  DISETUJUI: { tone: 'ok', icon: 'check' },
  NORMAL: { tone: 'ok', icon: 'check' },
  CONFIRMED: { tone: 'ok', icon: 'check' },
  DISERAHKAN: { tone: 'ok', icon: 'check' },
  DITERIMA: { tone: 'ok', icon: 'check' },
  DIBELI: { tone: 'ok', icon: 'check' },
  WON: { tone: 'ok', icon: 'check' },
  VERIFIED: { tone: 'ok', icon: 'check' },
  BERHASIL: { tone: 'ok', icon: 'check' },

  PENDING: { tone: 'warn', icon: 'clock' },
  PENDING_APPROVAL: { tone: 'warn', icon: 'clock' },
  MENUNGGU: { tone: 'warn', icon: 'clock' },
  MENUNGGU_BARANG: { tone: 'warn', icon: 'clock' },
  REVISI: { tone: 'warn', icon: 'alert' },
  PARTIAL: { tone: 'warn', icon: 'clock' },
  SEBAGIAN: { tone: 'warn', icon: 'clock' },
  FINISHING: { tone: 'warn', icon: 'clock' },
  FABRIKASI: { tone: 'warn', icon: 'clock' },
  FABRIKASI_WS: { tone: 'warn', icon: 'clock' },
  RETUR: { tone: 'warn', icon: 'alert' },
  KENDALA_RETUR: { tone: 'warn', icon: 'alert' },
  REFUND: { tone: 'warn', icon: 'alert' },
  URGENT: { tone: 'warn', icon: 'alert' },
  PRIORITAS: { tone: 'warn', icon: 'alert' },
  STOK_MENIPIS: { tone: 'warn', icon: 'alert' },

  BATAL: { tone: 'danger', icon: 'close' },
  VOID: { tone: 'danger', icon: 'close' },
  CANCELLED: { tone: 'danger', icon: 'close' },
  REJECTED: { tone: 'danger', icon: 'close' },
  DITOLAK: { tone: 'danger', icon: 'close' },
  RUSAK: { tone: 'danger', icon: 'close' },
  KENDALA_RUSAK: { tone: 'danger', icon: 'close' },
  OVER: { tone: 'danger', icon: 'alert' },
  ERROR: { tone: 'danger', icon: 'alert' },
  GAGAL: { tone: 'danger', icon: 'close' },
  LOST: { tone: 'danger', icon: 'close' },

  ACTIVE: { tone: 'info', icon: 'info' },
  ON_GOING: { tone: 'info', icon: 'clock' },
  ONGOING: { tone: 'info', icon: 'clock' },
  TERBIT: { tone: 'info', icon: 'info' },
  ISSUED: { tone: 'info', icon: 'info' },
  TERKIRIM: { tone: 'info', icon: 'info' },
  SENT: { tone: 'info', icon: 'info' },
  SUBMITTED: { tone: 'info', icon: 'clock' },
  OTW: { tone: 'info', icon: 'clock' },
  PROSES: { tone: 'info', icon: 'clock' },
  IN_PROGRESS: { tone: 'info', icon: 'clock' },
  INSTALASI: { tone: 'info', icon: 'clock' },

  DRAFT: { tone: 'neutral', icon: 'dot' },
  DRAF: { tone: 'neutral', icon: 'dot' },
  NOT_START: { tone: 'neutral', icon: 'dot' },
  NOT_STARTED: { tone: 'neutral', icon: 'dot' },
  PLANNING: { tone: 'neutral', icon: 'dot' },
  PERENCANAAN: { tone: 'neutral', icon: 'dot' },
  CLOSED: { tone: 'neutral', icon: 'dot' },
  TUTUP: { tone: 'neutral', icon: 'dot' },
  ARCHIVED: { tone: 'neutral', icon: 'dot' },
  ARSIP: { tone: 'neutral', icon: 'dot' },
  MASUK_GUDANG: { tone: 'neutral', icon: 'dot' }
})

export function getStatusMeta(status) {
  const key = String(status || '').toUpperCase().trim().replace(/[\s-]+/g, '_')
  return STATUS_META[key] || { tone: 'neutral', icon: 'dot' }
}

/**
 * Semantic status pill that always pairs color with an icon and text label.
 */
export function Badge({
  status,
  tone,
  label,
  icon = true,
  size = 'sm',
  className = '',
  children,
  ...rest
}) {
  const meta = getStatusMeta(status)
  const resolvedTone = tone || meta.tone
  const iconSize = size === 'md' ? 14 : 12
  const classes = [
    styles.badge,
    size === 'md' ? styles.badgeMd : styles.badgeSm,
    TONE_CLASS[resolvedTone] || styles.badgeNeutral,
    className
  ]
    .filter(Boolean)
    .join(' ')

  let iconNode = null
  if (icon === true) {
    const iconName = meta.icon || DEFAULT_ICON_FOR_TONE[resolvedTone] || 'dot'
    iconNode = <Icon name={iconName} size={iconSize} strokeWidth={2.1} />
  } else if (typeof icon === 'string') {
    iconNode = <Icon name={icon} size={iconSize} strokeWidth={2.1} />
  } else if (icon) {
    iconNode = icon
  }

  const text = children ?? label ?? (status ? String(status) : '—')

  return (
    <span className={classes} {...rest}>
      {iconNode}
      <span>{text}</span>
    </span>
  )
}
