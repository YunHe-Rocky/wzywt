"use client";

import {
  apiRequest,
  jsonRequest,
  type ApiResult,
} from "@/features/shared/client/api";

export interface AdminAnnouncement {
  id: number;
  title: string;
  version: string | null;
  brief: string;
  content: string | null;
  slug: string;
  published: boolean;
  createdAt: string;
  updatedAt: string;
  date: string;
}

export interface ChangelogEntry {
  slug: string;
  date: string;
  title: string;
  version: string | null;
  desc: string;
}

export const listChangelogEntries = (signal?: AbortSignal): Promise<ApiResult<{ entries: ChangelogEntry[] }>> =>
  apiRequest("/api/changelog", { signal, cache: "no-store" });

interface AnnouncementListResponse {
  announcements: AdminAnnouncement[];
  error?: string;
}

interface AnnouncementMutationResponse extends Partial<AdminAnnouncement> {
  ok?: boolean;
  error?: string;
}

export interface AnnouncementWriteInput {
  version: string;
  title: string;
  content: string;
  slug?: string;
  published?: boolean;
}

export function createAnnouncementDetailApiPath(routeSlug: string): string {
  let slug = routeSlug;
  try {
    slug = decodeURIComponent(routeSlug);
  } catch {
    // Preserve malformed route input so the API can return a normal not-found response.
  }
  return `/api/changelog?slug=${encodeURIComponent(slug)}`;
}

export const listAdminAnnouncements = (): Promise<ApiResult<AnnouncementListResponse>> =>
  apiRequest("/api/admin/announcements");

export const createAdminAnnouncement = (
  body: Pick<AnnouncementWriteInput, "version" | "title" | "content">,
): Promise<ApiResult<AnnouncementMutationResponse>> =>
  jsonRequest("/api/admin/announcements", "POST", body);

export const updateAdminAnnouncement = (
  id: number,
  body: AnnouncementWriteInput | { published: boolean },
): Promise<ApiResult<AnnouncementMutationResponse>> =>
  jsonRequest(`/api/announcements/${id}`, "PUT", body);

export const deleteAdminAnnouncement = (
  id: number,
): Promise<ApiResult<AnnouncementMutationResponse>> =>
  apiRequest(`/api/announcements/${id}`, { method: "DELETE" });
