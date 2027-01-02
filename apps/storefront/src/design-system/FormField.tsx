import { useId, type InputHTMLAttributes, type ReactNode } from "react";
import { buildDescribedBy, joinClassNames } from "./a11yHelpers";
import styles from "./FormField.module.css";

export type FormSurface = "light" | "dark";

export interface FormFieldControlProps {
  id: string;
  "aria-invalid"?: true;
  "aria-describedby"?: string;
  required?: boolean;
  className: string;
}

export interface FormFieldProps {
  label: string;
  id?: string;
  surface?: FormSurface;
  labelHidden?: boolean;
  required?: boolean;
  hint?: string;
  error?: string;
  describedBy?: string;
  className?: string;
  children: (controlProps: FormFieldControlProps) => ReactNode;
}

export interface FormControlStyleOptions {
  surface?: FormSurface;
  hasError?: boolean;
  className?: string;
}

export function getFormControlClassName({
  surface = "light",
  hasError = false,
  className,
}: FormControlStyleOptions = {}): string {
  return joinClassNames(
    styles.control,
    surface === "dark" && styles.controlDark,
    hasError && styles.controlError,
    className
  );
}

export interface TextInputProps extends InputHTMLAttributes<HTMLInputElement> {
  surface?: FormSurface;
  hasError?: boolean;
}

/**
 * Styled native `<input>` consuming light or dark Design System tokens.
 */
export function TextInput({
  surface = "light",
  hasError = false,
  className,
  ...rest
}: TextInputProps) {
  return (
    <input
      className={getFormControlClassName({
        surface,
        hasError: hasError || rest["aria-invalid"] === true || rest["aria-invalid"] === "true",
        className,
      })}
      {...rest}
    />
  );
}

/**
 * Accessible form field primitive wiring `<label htmlFor>`, optional `hint`,
 * and `role="alert"` error messaging via `aria-describedby` and `aria-invalid`.
 */
export function FormField({
  label,
  id,
  surface = "light",
  labelHidden = false,
  required = false,
  hint,
  error,
  describedBy,
  className,
  children,
}: FormFieldProps) {
  const generatedId = useId();
  const fieldId = id ?? generatedId;
  const hintId = hint ? `${fieldId}-hint` : undefined;
  const errorId = error ? `${fieldId}-error` : undefined;
  const ariaDescribedBy = buildDescribedBy(errorId, hintId, describedBy);
  const isDark = surface === "dark";

  const controlProps: FormFieldControlProps = {
    id: fieldId,
    "aria-invalid": error ? true : undefined,
    "aria-describedby": ariaDescribedBy,
    required: required || undefined,
    className: getFormControlClassName({ surface, hasError: Boolean(error) }),
  };

  return (
    <div
      className={joinClassNames(styles.field, className)}
      data-surface={isDark ? "dark" : undefined}
    >
      <label
        htmlFor={fieldId}
        className={joinClassNames(
          styles.label,
          isDark && styles.labelDark,
          labelHidden && styles.srOnly
        )}
      >
        {label}
        {required ? (
          <span
            className={joinClassNames(
              styles.requiredMark,
              isDark && styles.requiredMarkDark
            )}
            aria-hidden="true"
          >
            *
          </span>
        ) : null}
      </label>

      {children(controlProps)}

      {hint ? (
        <p
          id={hintId}
          className={joinClassNames(styles.hint, isDark && styles.hintDark)}
        >
          {hint}
        </p>
      ) : null}

      {error ? (
        <p id={errorId} role="alert" className={styles.error}>
          {error}
        </p>
      ) : null}
    </div>
  );
}
