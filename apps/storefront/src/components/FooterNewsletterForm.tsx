"use client";

import { useState, type FormEvent } from "react";
import { Button } from "../design-system/Button";
import { FormField, TextInput } from "../design-system/FormField";
import styles from "./Footer.module.css";

export function FooterNewsletterForm() {
  const [email, setEmail] = useState("");
  const [subscribed, setSubscribed] = useState(false);

  function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (email.trim()) {
      setSubscribed(true);
    }
  }

  return (
    <div>
      <form onSubmit={handleSubmit} className={styles.newsletterForm}>
        <FormField
          label="Email address"
          surface="dark"
          labelHidden
          className={styles.newsletterField}
        >
          {({ className: _controlClassName, ...inputProps }) => (
            <TextInput
              {...inputProps}
              surface="dark"
              type="email"
              placeholder="Email address"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
                if (subscribed) {
                  setSubscribed(false);
                }
              }}
            />
          )}
        </FormField>

        <Button
          variant="light"
          size="sm"
          type="submit"
          className={styles.newsletterSubmit}
        >
          Join
        </Button>
      </form>

      <div role="status" aria-live="polite" className={styles.feedback}>
        {subscribed ? "Added to the roast dispatch list." : null}
      </div>
    </div>
  );
}
