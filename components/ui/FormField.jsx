import React, { useId } from 'react'
import styles from './FormField.module.css'
import { Icon } from './icons'

/**
 * Accessible form field supporting input, select, and textarea with always-visible
 * label, Sage focus ring, 44px touch height, and inline Rose error state.
 */
export const FormField = React.forwardRef(function FormField(
  {
    id,
    label,
    as = 'input',
    type = 'text',
    options = [],
    hint = '',
    helperText = '',
    error = '',
    required = false,
    rows = 3,
    className = '',
    inputClassName = '',
    children,
    ...rest
  },
  ref
) {
  const generatedId = useId()
  const fieldId = id || generatedId
  const resolvedHint = hint || helperText
  const hintId = resolvedHint ? `${fieldId}-hint` : undefined
  const errorId = error ? `${fieldId}-error` : undefined
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined

  const mode = as !== 'input' ? as : (type === 'select' || type === 'textarea' ? type : 'input')
  const controlClasses = [
    styles.control,
    mode === 'textarea' ? styles.controlTextarea : '',
    error ? styles.controlInvalid : '',
    inputClassName
  ]
    .filter(Boolean)
    .join(' ')

  const commonProps = {
    ref,
    id: fieldId,
    className: controlClasses,
    required,
    'aria-required': required ? 'true' : undefined,
    'aria-invalid': error ? 'true' : undefined,
    'aria-describedby': describedBy,
    ...rest
  }

  return (
    <div className={[styles.field, className].filter(Boolean).join(' ')}>
      {label && (
        <label htmlFor={fieldId} className={styles.fieldLabel}>
          <span>{label}</span>
          {required && <span className={styles.requiredMark} aria-hidden="true">*</span>}
        </label>
      )}

      {mode === 'select' ? (
        <select {...commonProps}>
          {options.map((opt, idx) => {
            if (opt && typeof opt === 'object') {
              return (
                <option key={opt.value ?? idx} value={opt.value} disabled={opt.disabled}>
                  {opt.label ?? opt.value}
                </option>
              )
            }
            return (
              <option key={String(opt)} value={opt}>
                {String(opt)}
              </option>
            )
          })}
          {children}
        </select>
      ) : mode === 'textarea' ? (
        <textarea rows={rows} {...commonProps} />
      ) : (
        <input type={type} {...commonProps} />
      )}

      {resolvedHint && !error && (
        <span id={hintId} className={styles.fieldHint}>
          {resolvedHint}
        </span>
      )}

      {error && (
        <span id={errorId} className={styles.fieldError} role="alert">
          <Icon name="alert" size={14} strokeWidth={2} />
          <span>{error}</span>
        </span>
      )}
    </div>
  )
})
