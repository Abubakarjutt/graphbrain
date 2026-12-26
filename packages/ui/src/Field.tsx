import { useId, type AriaAttributes, type ComponentProps, type ReactNode } from 'react'

type FieldProps = {
  label: string
  help?: ReactNode
  /** What is wrong and how to fix it. Marks the field as invalid. */
  error?: string
}

export function Input({ label, help, error, className = '', ...props }: ComponentProps<'input'> & FieldProps) {
  const field = useField(props, { label, help, error })
  return field.wrap(<input {...props} {...field.control} className={`ui-input ${className}`} />)
}

export function TextArea({ label, help, error, className = '', ...props }: ComponentProps<'textarea'> & FieldProps) {
  const field = useField(props, { label, help, error })
  return field.wrap(<textarea {...props} {...field.control} className={`ui-input ${className}`} />)
}

/** A native select: the browser's own keyboard use and menu. */
export function Select({ label, help, error, className = '', ...props }: ComponentProps<'select'> & FieldProps) {
  const field = useField(props, { label, help, error })
  return field.wrap(<select {...props} {...field.control} className={`ui-input ${className}`} />)
}

function useField(
  { id: givenId, 'aria-describedby': describedBy }: { id?: string } & Pick<AriaAttributes, 'aria-describedby'>,
  { label, help, error }: FieldProps,
) {
  const ownId = useId()
  const id = givenId ?? ownId
  const [helpId, errorId] = [`${id}-help`, `${id}-error`]
  return {
    control: {
      id,
      'aria-invalid': error ? true : undefined,
      'aria-describedby': [describedBy, help && helpId, error && errorId].filter(Boolean).join(' ') || undefined,
    },
    wrap: (control: ReactNode) => (
      <div className="ui-field">
        <label htmlFor={id}>{label}</label>
        {control}
        {help && (
          <div id={helpId} className="ui-help">
            {help}
          </div>
        )}
        {error && (
          <div id={errorId} className="ui-error" role="alert">
            {error}
          </div>
        )}
      </div>
    ),
  }
}
