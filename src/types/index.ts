import { type ServiceId } from "../services/service-registry"

export type AppView = "accounts" | "favorites" | "settings" | "flow" | "prompts" | "motion" | "bulk" | "affiliate" | "logs"

export type BookmarkServiceId = "flow" | "chatgpt" | "gemini" | "shopee"

export type ServiceBookmark = {
  id: string
  name: string
  url: string
}

export type Account = {
  id: string
  name: string
  email: string | null
  avatarUrl: string | null
  avatar: string
  favorite: boolean
  order: number
  addedAt?: number
  lastOpenedAt?: number
  service?: ServiceId
  flowSessionId?: string
  /** Facebook only: "token" profiles use the Graph API Page view instead of a browser. */
  facebookMode?: "token"
}

export const BUILTIN_TOOLS: Partial<Record<ServiceId, ServiceBookmark[]>> = {
  flow: [{ id: "storyboard", name: "Storyboard", url: "https://flow.google.com/shared/tool/c66ec783-8729-4035-9934-b7f48907365c" }],
  gemini: [{ id: "tts", name: "Gemini TTS", url: "https://share.gemini.google/jLVZLHqihx0e" }],
  shopee: [
    { id: "shopee-home", name: "Shopee", url: "https://shopee.co.id/" },
    { id: "shopee-affiliate", name: "Affiliate", url: "https://affiliate.shopee.co.id/" },
    { id: "shopee-seller", name: "Seller Centre", url: "https://seller.shopee.co.id/" },
  ],
}

export const serviceOf = (account: Account): ServiceId => account.service || "flow"

export const BOOKMARK_STORAGE_KEYS: Record<BookmarkServiceId, string> = {
  gemini: "flowpilot-gemini-bookmarks",
  flow: "flowpilot-flow-bookmarks",
  chatgpt: "flowpilot-chatgpt-bookmarks",
  shopee: "flowpilot-shopee-bookmarks",
}

export const supportsBookmarks = (service: ServiceId): service is BookmarkServiceId =>
  service === "flow" || service === "chatgpt" || service === "gemini" || service === "shopee"

export const isBookmarkUrl = (service: BookmarkServiceId, value: string) => {
  try {
    const url = new URL(value)
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password
    ) return false
    if (service === "gemini") return url.hostname === "gemini.google.com" || (url.hostname === "share.gemini.google" && url.pathname === "/jLVZLHqihx0e")
    if (service === "chatgpt") return url.hostname === "chatgpt.com"
    if (service === "shopee") return url.hostname === "shopee.co.id" || url.hostname.endsWith(".shopee.co.id")
    return (
      (url.hostname === "flow.google.com" &&
        (url.pathname === "/" || url.pathname.startsWith("/project/") || url.pathname.startsWith("/library") || url.pathname === "/shared/tool/c66ec783-8729-4035-9934-b7f48907365c")) ||
      (url.hostname === "labs.google" &&
        (url.pathname === "/fx/tools/flow" || url.pathname.startsWith("/fx/tools/flow/")))
    )
  } catch {
    return false
  }
}

export const loadBookmarks = (service: BookmarkServiceId): ServiceBookmark[] => {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(BOOKMARK_STORAGE_KEYS[service]) || "[]")
    if (!Array.isArray(stored)) return []
    return stored.filter((item): item is ServiceBookmark => {
      if (!item || typeof item !== "object") return false
      const bookmark = item as Partial<ServiceBookmark>
      return (
        typeof bookmark.id === "string" &&
        typeof bookmark.name === "string" &&
        bookmark.name.trim().length > 0 &&
        bookmark.name.length <= 50 &&
        typeof bookmark.url === "string" &&
        bookmark.url.length <= 2048 &&
        isBookmarkUrl(service, bookmark.url)
      )
    })
  } catch {
    return []
  }
}

export const bookmarkUrlExample = (service: BookmarkServiceId) =>
  service === "flow"
    ? "https://flow.google.com/project/..."
    : service === "gemini"
      ? "https://gemini.google.com/gem/..."
      : service === "shopee"
        ? "https://affiliate.shopee.co.id/..."
        : "https://chatgpt.com/..."
