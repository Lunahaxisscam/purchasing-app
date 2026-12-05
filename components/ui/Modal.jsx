import React, { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import styles from './Modal.module.css'
import { Button } from './Button'
import { Icon } from './icons'

const SIZE_CLASS = {
  sm: styles.sizeSm,
  md: styles.sizeMd,
  lg: styles.sizeLg,
  xl: styles.sizeXl
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])'
].join(', ')

function getFocusableElements(container) {
  if (!container) return []
  return Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR)).filter(
    (el) => !el.hasAttribute('disabled') && el.getAttribute('aria-hidden') !== 'true'
  )
}

/**
 * Accessible dialog portal with Escape close, focus trapping, body scroll lock,
 * and automatic focus restoration to the triggering element on close.
 */
export function Modal({
  open = false,
  onClose,
  title,
  description = '',
  size = 'md',
  closeOnBackdrop = true,
  closeOnEscape = true,
  closeLabel = 'Tutup dialog',
  initialFocusRef = null,
  footer = null,
  className = '',
  children
}) {
  const [mounted, setMounted] = useState(false)
  const titleId = useId()
  const descId = useId()
  const dialogRef = useRef(null)
  const previousFocusRef = useRef(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  useEffect(() => {
    setMounted(true)
  }, [])

  useEffect(() => {
    if (!open || typeof document === 'undefined') return undefined

    previousFocusRef.current = document.activeElement
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'

    const frame = window.requestAnimationFrame(() => {
      const target = initialFocusRef?.current
      if (target && typeof target.focus === 'function') {
        target.focus()
        return
      }
      const focusables = getFocusableElements(dialogRef.current)
      if (focusables.length > 0) {
        focusables[0].focus()
      } else {
        dialogRef.current?.focus()
      }
    })

    const handleKeyDown = (event) => {
      if (event.key === 'Escape' && closeOnEscape) {
        event.preventDefault()
        event.stopPropagation()
        onCloseRef.current?.()
        return
      }

      if (event.key === 'Tab') {
        const focusables = getFocusableElements(dialogRef.current)
        if (focusables.length === 0) {
          event.preventDefault()
          dialogRef.current?.focus()
          return
        }
        const first = focusables[0]
        const last = focusables[focusables.length - 1]
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault()
          last.focus()
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault()
          first.focus()
        }
      }
    }

    document.addEventListener('keydown', handleKeyDown)

    return () => {
      window.cancelAnimationFrame(frame)
      document.removeEventListener('keydown', handleKeyDown)
      document.body.style.overflow = prevOverflow
      const prevEl = previousFocusRef.current
      if (prevEl && typeof prevEl.focus === 'function' && document.contains(prevEl)) {
        prevEl.focus()
      }
    }
  }, [open, closeOnEscape, initialFocusRef])

  if (!mounted || !open || typeof document === 'undefined') return null

  const dialogClasses = [
    styles.dialog,
    SIZE_CLASS[size] || styles.sizeMd,
    className
  ]
    .filter(Boolean)
    .join(' ')

  return createPortal(
    <div
      className={styles.backdrop}
      onMouseDown={(e) => {
        if (closeOnBackdrop && e.target === e.currentTarget) {
          onCloseRef.current?.()
        }
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={title ? titleId : undefined}
        aria-describedby={description ? descId : undefined}
        tabIndex={-1}
        className={dialogClasses}
      >
        <div className={styles.header}>
          <div className={styles.headerText}>
            {title && (
              <h2 id={titleId} className={styles.title}>
                {title}
              </h2>
            )}
            {description && (
              <p id={descId} className={styles.description}>
                {description}
              </p>
            )}
          </div>
          {onClose && (
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              aria-label={closeLabel}
              onClick={() => onCloseRef.current?.()}
            >
              <Icon name="close" size={18} />
            </Button>
          )}
        </div>

        <div className={styles.body}>{children}</div>

        {footer && <div className={styles.footer}>{footer}</div>}
      </div>
    </div>,
    document.body
  )
}
