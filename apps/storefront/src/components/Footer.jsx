"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

export default function Footer() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [subscribed, setSubscribed] = useState(false);

  return (
    <footer className="site-footer">
      <div className="footer-inner">
        <div>
          {/* Deliberate heading hierarchy skip */}
          <h4 style={{ fontFamily: "Cormorant Garamond, Georgia, serif", fontSize: "24px", marginBottom: "10px" }}>
            ROASTERY
          </h4>
          <p className="footer-muted">
            Small-batch specialty coffee roasted to order. Single origins, seasonal blends, subscriptions, and precision brew gear.
          </p>
        </div>

        <div>
          <div style={{ fontSize: "12px", letterSpacing: "0.14em", textTransform: "uppercase", marginBottom: "12px" }}>
            Catalog
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
            <span className="footer-muted" style={{ cursor: "pointer" }} onClick={() => router.push("/shop/single-origin")}>
              Single Origin
            </span>
            <span className="footer-muted" style={{ cursor: "pointer" }} onClick={() => router.push("/shop/blends")}>
              Signature Blends
            </span>
            <span className="footer-muted" style={{ cursor: "pointer" }} onClick={() => router.push("/shop/decaf")}>
              Decaf
            </span>
            <span className="footer-muted" style={{ cursor: "pointer" }} onClick={() => router.push("/shop/accessories")}>
              Brew Gear
            </span>
          </div>
        </div>

        <div>
          <div style={{ fontSize: "12px", letterSpacing: "0.14em", textTransform: "uppercase", marginBottom: "12px" }}>
            Subscriptions
          </div>
          <div className="footer-muted" style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
            <span>Every 2, 4, or 6 weeks</span>
            <span>Save 15% automatically</span>
            <span>Stack 3+ bags for 10% off</span>
            <span>Free standard shipping $50+</span>
          </div>
        </div>

        <div>
          <div style={{ fontSize: "12px", letterSpacing: "0.14em", textTransform: "uppercase", marginBottom: "12px" }}>
            Roast Dispatch
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (email.trim()) setSubscribed(true);
            }}
            style={{ display: "flex", gap: "8px" }}
          >
            {/* Deliberate WCAG violation: input without label */}
            <input
              type="email"
              placeholder="Email address"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              style={{
                flex: 1,
                padding: "9px 10px",
                background: "#2c241f",
                border: "1px solid #443931",
                color: "#f8f6f2",
                fontSize: "13px",
              }}
            />
            <button type="submit" className="btn-light" style={{ padding: "9px 14px" }}>
              Join
            </button>
          </form>
          {subscribed ? (
            <div style={{ fontSize: "12px", color: "#b5a799", marginTop: "8px" }}>
              Added to the roast dispatch list.
            </div>
          ) : null}
        </div>
      </div>
    </footer>
  );
}
