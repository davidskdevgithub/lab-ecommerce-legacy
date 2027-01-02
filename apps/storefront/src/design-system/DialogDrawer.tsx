"use client";

import { useId, type ReactElement, type ReactNode } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { joinClassNames, resolveDialogDescribedBy } from "./a11yHelpers";
import styles from "./DialogDrawer.module.css";

export interface DialogDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  side?: "left" | "right";
  title: ReactNode;
  description?: string;
  closeLabel: string;
  closeTestId?: string;
  contentTestId?: string;
  trigger?: ReactElement;
  footer?: ReactNode;
  children: ReactNode;
  contentClassName?: string;
  bodyClassName?: string;
}

/**
 * Accessible slide-over drawer primitive over `@radix-ui/react-dialog`.
 * Guarantees `role="dialog"`, `aria-modal="true"`, focus trap, `Escape` dismissal,
 * background scroll lock, and automatic focus restoration to the trigger.
 */
export function DialogDrawer({
  open,
  onOpenChange,
  side = "right",
  title,
  description,
  closeLabel,
  closeTestId,
  contentTestId,
  trigger,
  footer,
  children,
  contentClassName,
  bodyClassName,
}: DialogDrawerProps) {
  const descriptionId = useId();
  const describedBy = resolveDialogDescribedBy(description, descriptionId);

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      {trigger != null ? <Dialog.Trigger asChild>{trigger}</Dialog.Trigger> : null}

      <Dialog.Portal>
        <Dialog.Overlay className={styles.overlay} />
        <Dialog.Content
          className={joinClassNames(
            styles.content,
            side === "left" ? styles.sideLeft : styles.sideRight,
            contentClassName
          )}
          data-testid={contentTestId}
          aria-describedby={describedBy}
        >
          <div className={styles.header}>
            <div className={styles.headingGroup}>
              <Dialog.Title className={styles.title}>{title}</Dialog.Title>
              {describedBy ? (
                <Dialog.Description
                  id={descriptionId}
                  className={styles.description}
                >
                  {description}
                </Dialog.Description>
              ) : null}
            </div>

            <Dialog.Close asChild>
              <button
                type="button"
                className={styles.closeBtn}
                aria-label={closeLabel}
                data-testid={closeTestId}
              >
                <span aria-hidden="true">×</span>
              </button>
            </Dialog.Close>
          </div>

          <div className={joinClassNames(styles.body, bodyClassName)}>
            {children}
          </div>

          {footer != null ? <div className={styles.footer}>{footer}</div> : null}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
