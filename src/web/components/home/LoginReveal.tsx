"use client";

import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";

export function LoginReveal() {
  const search = useSearchParams();
  const arriving = search.get("_from") === "login";
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!arriving) { setVisible(false); return; }
    setVisible(true);
    const timer = window.setTimeout(() => setVisible(false), 1800);
    return () => window.clearTimeout(timer);
  }, [arriving]);
  return visible ? <span className="edition-login-confirmation" role="status">已登录</span> : null;
}
