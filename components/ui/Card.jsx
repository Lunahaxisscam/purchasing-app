import React from 'react'
import styles from './ui.module.css'

const TONE_CLASS = {
  default: '',
  sand: styles.toneSand,
  sage: styles.toneSage,
  muted: styles.toneMuted
}

const PAD_CLASS = {
  none: '',
  sm: styles.cardPadSm,
  md: styles.cardPadMd,
  lg: styles.cardPadLg
}

export function CardHeader({ title, subtitle, actions, titleAs = 'h2', className = '', children }) {
  const Heading = titleAs
  return (
    <div className={[styles.cardHeader, className].filter(Boolean).join(' ')}>
      <div className={styles.cardHeaderText}>
        {title && <Heading className={styles.cardTitle}>{title}</Heading>}
        {subtitle && <p className={styles.cardSubtitle}>{subtitle}</p>}
        {children}
      </div>
      {actions && <div className={styles.cardActions}>{actions}</div>}
    </div>
  )
}

export function CardBody({ className = '', children }) {
  return <div className={className}>{children}</div>
}

export function CardFooter({ className = '', children }) {
  return <div className={[styles.cardFooter, className].filter(Boolean).join(' ')}>{children}</div>
}

/**
 * Border-first surface container aligned with Noir Sage v0.2 tokens.
 */
export function Card({
  title,
  subtitle,
  actions,
  footer,
  tone = 'default',
  padding = 'md',
  elevated = false,
  titleAs = 'h2',
  className = '',
  children,
  ...rest
}) {
  const classes = [
    styles.card,
    TONE_CLASS[tone] || '',
    PAD_CLASS[padding] ?? styles.cardPadMd,
    elevated ? styles.elevated : '',
    className
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <section className={classes} {...rest}>
      {(title || subtitle || actions) && (
        <CardHeader title={title} subtitle={subtitle} actions={actions} titleAs={titleAs} />
      )}
      {children}
      {footer && <CardFooter>{footer}</CardFooter>}
    </section>
  )
}
