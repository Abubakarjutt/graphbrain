import { useEffect, useRef, type ReactNode } from 'react'
import { Brand } from './Brand'
import { ThemeToggle } from './ThemeToggle'
import { UpdateNotice } from './UpdateNotice'

/** A page outside a company: signing in, invitations and creating a company. */
export function AuthPage({
  title,
  intro,
  children,
  footer,
}: {
  title: string
  intro?: ReactNode
  children?: ReactNode
  footer?: ReactNode
}) {
  return (
    <main className="auth">
      <title>{`${title} · Graphbrain`}</title>
      <div role="status" className="auth-notice">
        <UpdateNotice />
      </div>
      <div className="auth-top">
        <Brand />
        <ThemeToggle />
      </div>
      <div className="auth-card">
        <h1>{title}</h1>
        {intro && <p className="auth-intro">{intro}</p>}
        {children}
      </div>
      {footer && <div className="auth-foot">{footer}</div>}
    </main>
  )
}

/** Checked by the caller. New `errors` move focus to the first field that is wrong. */
export function AuthForm({
  errors,
  onSubmit,
  children,
}: {
  errors: object
  onSubmit: () => void
  children: ReactNode
}) {
  const form = useRef<HTMLFormElement>(null)
  useEffect(() => {
    form.current!.querySelector<HTMLElement>('[aria-invalid=true]')?.focus()
  }, [errors])
  return (
    <form
      ref={form}
      noValidate
      onSubmit={(e) => {
        e.preventDefault()
        onSubmit()
      }}
    >
      {children}
    </form>
  )
}

/** Something went wrong with the whole form. Stays until the next try. */
export function FormProblem({ children }: { children: ReactNode }) {
  return (
    <div role="alert">{children && <p className="form-problem">{children}</p>}</div>
  )
}

/** Only seen when loading takes a moment. `busy`: a reload now would break something. */
export function Splash({ children = 'Opening Graphbrain…', busy }: { children?: ReactNode; busy?: boolean }) {
  return (
    <main className="splash" aria-busy={busy}>
      <Brand />
      <p role="status">{children}</p>
    </main>
  )
}
