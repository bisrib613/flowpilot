(function flowpilotFreshLogin(email, password) {
  const origin = window.location.origin;
  const hostname = (window.location.hostname || "").toLowerCase();
  const isGoogleAccounts = origin === "https://accounts.google.com";
  const isGooglePromptHost =
    window.location.protocol === "https:" &&
    hostname.endsWith(".google.com") &&
    hostname !== "flow.google.com" &&
    !isGoogleAccounts;
  if ((!isGoogleAccounts && !isGooglePromptHost) || window.self !== window.top) {
    return "wrong_origin";
  }

  const expected = typeof email === "string" ? email.trim().toLowerCase() : "";
  const secret = typeof password === "string" ? password : "";
  const state = (window.__flowpilotFreshState = window.__flowpilotFreshState || {
    emailFilled: false,
    emailClicked: false,
    passwordFilled: false,
    passwordClicked: false,
    chooserClicked: false,
    lastDismissAt: 0,
  });

  const isVisible = (el) =>
    el instanceof HTMLElement && el.getClientRects().length > 0 &&
    window.getComputedStyle(el).visibility !== "hidden" &&
    window.getComputedStyle(el).display !== "none";

  const buttonReady = (btn) =>
    btn && isVisible(btn) && !btn.disabled &&
    btn.getAttribute("aria-disabled") !== "true" &&
    !btn.closest("[inert], [aria-disabled='true']");

  const triggerClick = (el) => {
    try {
      const rect = el.getBoundingClientRect();
      const opts = {
        bubbles: true,
        cancelable: true,
        view: window,
        clientX: rect.left + rect.width / 2,
        clientY: rect.top + rect.height / 2,
      };
      el.focus?.();
      el.dispatchEvent(new PointerEvent("pointerdown", opts));
      el.dispatchEvent(new MouseEvent("mousedown", opts));
      el.dispatchEvent(new PointerEvent("pointerup", opts));
      el.dispatchEvent(new MouseEvent("mouseup", opts));
      el.click();
    } catch (_) {
      el.click();
    }
  };

  const resolveButton = (selector) => {
    const roots = Array.from(document.querySelectorAll(selector)).filter(isVisible);
    if (roots.length === 0) return null;
    const root = roots[0];
    const btn = root.matches('button, input[type="submit"]')
      ? root
      : root.querySelector('button, input[type="submit"], [role="button"]');
    return buttonReady(btn) ? btn : null;
  };

  function hasHardChallengeDom() {
    const challengeNodes = document.querySelectorAll(
      'iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[title*="captcha" i], ' +
      '[data-sitekey], .g-recaptcha, .h-captcha, [aria-label*="captcha" i], ' +
      'input[name="totpPin"], input[name="idvPin"], input[autocomplete="one-time-code"], ' +
      'input[name="ca"], #captchaimg'
    );
    return Array.from(challengeNodes).some(isVisible);
  }

  function dismissOptionalPrompt() {
    if (hasHardChallengeDom()) return false;
    if (Date.now() - state.lastDismissAt < 1800) return false;
    const dismissRe = /^(?:lain kali|lain waktu|nanti|lewati|batal|tidak,?\s*terima kasih|not now|no thanks|skip|cancel|maybe later|do this later)$/i;
    const candidates = Array.from(document.querySelectorAll('button, [role="button"], a, span, div'));
    for (const el of candidates) {
      if (!isVisible(el)) continue;
      if (el.children.length > 3) continue;
      const text = (el.innerText || el.textContent || el.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim();
      if (!dismissRe.test(text)) continue;
      const clickable = el.closest('button, [role="button"], a, [jsaction]') || el;
      if (!buttonReady(clickable)) continue;
      state.lastDismissAt = Date.now();
      triggerClick(clickable);
      return true;
    }
    return false;
  }

  function isVerificationChallenge() {
    const pathname = (window.location.pathname || "").toLowerCase();
    if (/\/(?:captcha|recaptcha|sorry)(?:\/|$)/i.test(pathname)) return true;
    if (/\/o\/oauth2\/(?:v2\/)?(?:auth\/)?consent/i.test(pathname)) return true;
    if (/\/challenge(?:\/|$)/i.test(pathname) && !/\/challenge\/pwd(?:\/|$)/i.test(pathname)) {
      return true;
    }
    return hasHardChallengeDom();
  }

  if (hasHardChallengeDom()) {
    return "verification_required";
  }

  const hasCredentialField =
    isGoogleAccounts &&
    Array.from(
      document.querySelectorAll('#identifierId, input[name="identifier"], input[name="Passwd"], #Passwd, input[type="password"]')
    ).some(isVisible);

  if (!hasCredentialField && dismissOptionalPrompt()) {
    return "prompt_dismissed";
  }

  const pathname = (window.location.pathname || "").toLowerCase();
  if (isGooglePromptHost || pathname.includes("/speedbump") || pathname.includes("/interstitial")) {
    return "verification_required";
  }

  if (isVerificationChallenge()) {
    return "verification_required";
  }

  if (!isGoogleAccounts) {
    return "waiting";
  }

  const errorNodes = Array.from(document.querySelectorAll(
    '[aria-live="assertive"], [jsname="B34EJ"], [data-error-code], .o6cuMc, .OyEIQ'
  )).filter(isVisible);
  const errorText = errorNodes.map((n) => (n.textContent || "").trim().toLowerCase()).join(" ");
  if (errorText) {
    if (/(?:wrong password|incorrect password|sandi salah|kata sandi salah)/i.test(errorText)) {
      return "wrong_password";
    }
    if (/(?:couldn.?t find your google account|tidak dapat menemukan akun google|couldn.?t find your account)/i.test(errorText)) {
      return "account_not_found";
    }
  }

  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;

  const passwordFields = Array.from(document.querySelectorAll(
    'input[name="Passwd"], input[type="password"], #Passwd'
  )).filter((n) => n instanceof HTMLInputElement && n.type === "password" && !n.disabled && isVisible(n));

  if (passwordFields.length === 1) {
    if (!secret) return "password_missing";
    const input = passwordFields[0];
    if (!state.passwordFilled && setter) {
      state.passwordFilled = true;
      input.focus?.();
      setter.call(input, secret);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
      return "password_filled";
    }
    if (!state.passwordClicked && input.value === secret) {
      const btn = resolveButton("#passwordNext, #signIn");
      if (btn) {
        state.passwordClicked = true;
        btn.click();
        return "password_submitted";
      }
    }
    return "waiting";
  }

  const emailFields = Array.from(document.querySelectorAll(
    '#identifierId, input[name="identifier"]'
  )).filter((n) => n instanceof HTMLInputElement && !n.disabled && isVisible(n));

  if (emailFields.length === 1 && expected) {
    const input = emailFields[0];
    if (!state.emailFilled && setter) {
      state.emailFilled = true;
      input.focus?.();
      setter.call(input, expected);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
      return "email_filled";
    }
    if (!state.emailClicked && input.value.trim().toLowerCase() === expected) {
      const btn = resolveButton('#identifierNext, button[type="submit"]');
      if (btn) {
        state.emailClicked = true;
        btn.click();
        return "email_submitted";
      }
    }
    return "waiting";
  }

  if (!state.chooserClicked && expected) {
    const chooserNodes = Array.from(document.querySelectorAll("[data-identifier], [data-email]"))
      .filter(isVisible);
    const match = chooserNodes.find((node) => {
      const val = (node.getAttribute("data-identifier") || node.getAttribute("data-email") || "")
        .trim().toLowerCase();
      return val === expected;
    });
    if (match) {
      state.chooserClicked = true;
      const clickable = match.closest('[role="link"], [role="button"], button, a') || match;
      clickable.click();
      return "chooser_clicked";
    }
  }

  if (dismissOptionalPrompt()) {
    return "prompt_dismissed";
  }

  return "waiting";
})(__FLOWPILOT_EMAIL__, __FLOWPILOT_PASSWORD__);
