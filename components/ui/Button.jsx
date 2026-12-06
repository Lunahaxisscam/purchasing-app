import React from 'react'
import styles from './ui.module.css'
import { Icon } from './icons'

const VARIANT_CLASS = {
  primary: styles.primary,
  secondary: styles.secondary,
  ghost: styles.ghost,
  danger: styles.danger
}

const SIZE_CLASS = {
  xs: styles.sizeXs,
  sm: styles.sizeSm,
  md: styles.sizeMd,
  lg: styles.sizeLg
}

function renderButtonIcon(icon, size) {
  if (!icon) return null
  if (typeof icon === 'string') return <Icon name={icon} size={size} />
  return icon
}

/**
 * Accessible standard button supporting Noir Sage v0.2 variants
 * (primary, secondary, ghost, danger) and >= 44px mobile touch targets.
 */
export const Button = React.forwardRef(function Button(
  {
    variant = 'primary',
    size = 'md',
    type = 'button',
    loading = false,
    disabled = false,
    iconOnly = false,
    fullWidth = false,
    leftIcon = null,
    rightIcon = null,
    className = '',
    children,
    ...rest
  },
  ref
) {
  const iconSize = size === 'xs' ? 13 : (size === 'sm' ? 14 : 16)
  const classes = [
    styles.button,
    VARIANT_CLASS[variant] || styles.primary,
    SIZE_CLASS[size] || styles.sizeMd,
    iconOnly ? styles.iconOnly : '',
    fullWidth ? styles.fullWidth : '',
    className
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <button
      ref={ref}
      type={type}
      className={classes}
      disabled={disabled || loading}
      aria-busy={loading ? 'true' : undefined}
      {...rest}
    >
      {loading ? (
        <Icon name="loader" size={iconSize} className={styles.spinner} />
      ) : (
        renderButtonIcon(leftIcon, iconSize)
      )}
      {children}
      {!loading && renderButtonIcon(rightIcon, iconSize)}
    </button>
  )
})
