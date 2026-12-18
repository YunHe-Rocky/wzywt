"use client";

import { useEffect, useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useAuth } from "@/features/auth/client";
import { protectedPageLoginRedirect } from "@/features/auth/redirect";
import { ArenaIcon } from "@/web/components/arena/ArenaIcon";
import { RolePreferenceEditor } from "@/web/components/me/RolePreferenceEditor";
import { AvatarUpload } from "@/web/components/me/AvatarUpload";
import { GameProfileEditor } from "@/web/components/me/GameProfileEditor";

export default function MePage() {
  const { user, loaded } = useAuth();
  const pathname = usePathname();
  const router = useRouter();
  const searchParams = useSearchParams();
  const [avatar, setAvatar] = useState<string | null | undefined>(user?.avatar);
  const returnPath = useMemo(() => {
    const query = searchParams.toString();
    return `${pathname}${query ? `?${query}` : ""}`;
  }, [pathname, searchParams]);

  useEffect(() => {
    if (loaded && !user) {
      router.replace(protectedPageLoginRedirect(returnPath));
    }
  }, [loaded, returnPath, router, user]);

  useEffect(() => {
    if (user?.avatar !== undefined) setAvatar(user.avatar);
  }, [user?.avatar]);

  if (!loaded || !user) {
    return (
      <div className="page-shell page-shell--narrow" role="status" aria-label="正在验证登录状态">
        <div className="skeleton" style={{ height: 300 }} />
      </div>
    );
  }

  return (
    <div className="page-shell page-shell--wide player-dossier">
      <header className="dossier-heading">
        <h1>个人空间</h1>
        <nav aria-label="档案目录">
          <a href="#game-identity"><ArenaIcon name="user" width={16} height={16} />游戏身份</a>
          <a href="#player-roles"><ArenaIcon name="crest" width={16} height={16} />分路与英雄</a>
        </nav>
      </header>
      <div className="dossier-spread">
        <aside className="dossier-identity" aria-label="选手档案">
          <div className="dossier-player">
            <AvatarUpload avatar={avatar} username={user.username} size={72} onUpdated={setAvatar} />
            <div>
              <h2>{user.username}</h2>
              <dl><dt>选手编号</dt><dd>#{user.userId}</dd></dl>
            </div>
          </div>
          <GameProfileEditor gameNickname={user.gameNickname} gameId={user.gameId} />
        </aside>
        <RolePreferenceEditor />
      </div>
    </div>
  );
}
