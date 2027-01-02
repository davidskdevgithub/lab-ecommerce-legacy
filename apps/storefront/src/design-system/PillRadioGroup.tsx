"use client";

import { useId, type ReactNode } from "react";
import { joinClassNames, resolveOptionDomId } from "./a11yHelpers";
import styles from "./PillRadioGroup.module.css";

export interface PillRadioOption<T extends string = string> {
  readonly value: T;
  readonly label: ReactNode;
  readonly description?: ReactNode;
  readonly testId?: string;
  readonly disabled?: boolean;
}

export interface PillRadioGroupProps<T extends string = string> {
  legend: string;
  name: string;
  options: readonly PillRadioOption<T>[];
  value: T | null;
  onChange: (value: T) => void;
  layout?: "pills" | "stacked";
  legendHidden?: boolean;
  allowReselect?: boolean;
  className?: string;
}

/**
 * Native `<fieldset>` + `<legend>` + visually-hidden `<input type="radio">` pill selector.
 *
 * `data-testid` is attached to the visible `<label>` (never the visually-hidden `<input>`)
 * so Playwright and `traffic-simulator` clicks hit the visible control cleanly without
 * `{ force: true }` while checking the underlying radio input.
 */
export function PillRadioGroup<T extends string = string>({
  legend,
  name,
  options,
  value,
  onChange,
  layout = "pills",
  legendHidden = false,
  allowReselect = false,
  className,
}: PillRadioGroupProps<T>) {
  const groupId = useId();

  return (
    <fieldset className={joinClassNames(styles.fieldset, className)}>
      <legend
        className={joinClassNames(styles.legend, legendHidden && styles.srOnly)}
      >
        {legend}
      </legend>

      <div
        className={joinClassNames(
          styles.options,
          layout === "stacked" ? styles.stacked : styles.pills
        )}
      >
        {options.map((option, index) => {
          const optionId = resolveOptionDomId(groupId, option.value, index);
          const isSelected = value === option.value;

          return (
            <label
              key={option.value}
              htmlFor={optionId}
              data-testid={option.testId}
              data-selected={isSelected ? "true" : "false"}
              data-disabled={option.disabled ? "true" : undefined}
              className={joinClassNames(
                styles.option,
                layout === "stacked" && styles.optionStacked,
                isSelected && styles.optionSelected,
                option.disabled && styles.optionDisabled
              )}
            >
              <input
                id={optionId}
                type="radio"
                name={name}
                value={option.value}
                checked={isSelected}
                disabled={option.disabled}
                onChange={() => {
                  if (!option.disabled) {
                    onChange(option.value);
                  }
                }}
                onClick={() => {
                  if (allowReselect && isSelected && !option.disabled) {
                    onChange(option.value);
                  }
                }}
                className={styles.nativeInput}
              />
              <span className={styles.optionLabel}>{option.label}</span>
              {option.description != null ? (
                <span className={styles.optionDescription}>
                  {option.description}
                </span>
              ) : null}
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
