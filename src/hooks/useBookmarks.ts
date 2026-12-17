import { useState } from "react"
import { SERVICES } from "../services/service-registry"
import {
  isBookmarkUrl,
  loadBookmarks,
  type BookmarkServiceId,
  type ServiceBookmark,
} from "../types"

export function useBookmarks() {
  const [bookmarksByService, setBookmarksByService] = useState<Record<BookmarkServiceId, ServiceBookmark[]>>(() => ({
    flow: loadBookmarks("flow"),
    chatgpt: loadBookmarks("chatgpt"),
    gemini: loadBookmarks("gemini"),
    shopee: loadBookmarks("shopee"),
  }))

  const saveBookmark = (
    bookmarkService: BookmarkServiceId,
    id: string | null,
    name: string,
    url: string
  ): string | null => {
    const cleanName = name.trim()
    const cleanUrl = url.trim()
    if (!cleanName) return "Enter a bookmark name."
    if (cleanName.length > 50) return "Bookmark name must be 50 characters or fewer."
    if (!cleanUrl || cleanUrl.length > 2048 || !isBookmarkUrl(bookmarkService, cleanUrl)) {
      return `Enter a valid ${SERVICES[bookmarkService].shortName} HTTPS URL.`
    }
    const serviceBookmarks = bookmarksByService[bookmarkService] || []
    if (serviceBookmarks.some((bookmark) => bookmark.id !== id && bookmark.url === cleanUrl)) {
      return `That ${SERVICES[bookmarkService].shortName} URL is already bookmarked.`
    }
    setBookmarksByService((current) => {
      const updated = id
        ? current[bookmarkService].map((bookmark) =>
            bookmark.id === id ? { ...bookmark, name: cleanName, url: cleanUrl } : bookmark
          )
        : [...(current[bookmarkService] || []), { id: crypto.randomUUID(), name: cleanName, url: cleanUrl }]
      try {
        localStorage.setItem(`flowpilot-${bookmarkService}-bookmarks`, JSON.stringify(updated))
      } catch (e) {
        console.error(e)
      }
      return { ...current, [bookmarkService]: updated }
    })
    return null
  }

  const deleteBookmark = (bookmarkService: BookmarkServiceId, id: string) => {
    setBookmarksByService((current) => {
      const updated = (current[bookmarkService] || []).filter((bookmark) => bookmark.id !== id)
      try {
        localStorage.setItem(`flowpilot-${bookmarkService}-bookmarks`, JSON.stringify(updated))
      } catch (e) {
        console.error(e)
      }
      return { ...current, [bookmarkService]: updated }
    })
  }

  return {
    bookmarksByService,
    saveBookmark,
    deleteBookmark,
  }
}
