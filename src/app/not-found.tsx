"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

export default function NotFound() {
  const mobile = /^\/m(?:\/|$)/.test(usePathname());
  return <section className="edition-not-found page-shell page-shell--medium">
    <span aria-hidden="true">404</span>
    <div><h1>页面不存在</h1>
      <Link className="btn-primary" href={mobile ? "/m" : "/"}>返回首页</Link>
    </div>
  </section>;
}
