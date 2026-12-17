import { useEffect, useRef, useState, type Dispatch, type PointerEvent as ReactPointerEvent, type SetStateAction } from "react"
import { type ProfileSort } from "../services/profile-features"
import { serviceOf, type Account, type AppView } from "../types"

export function useProfileDragReorder({
  view,
  query,
  profileSort,
  serviceAccounts,
  setAccounts,
}: {
  view: AppView
  query: string
  profileSort: ProfileSort
  serviceAccounts: Account[]
  setAccounts: Dispatch<SetStateAction<Account[]>>
}) {
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const [dragTargetId, setDragTargetId] = useState<string | null>(null)
  const [dragTargetAfter, setDragTargetAfter] = useState(false)
  const [dragOrderIds, setDragOrderIds] = useState<string[] | null>(null)
  const dragSourceRef = useRef<HTMLElement | null>(null)
  const dragPointerIdRef = useRef<number | null>(null)
  const dragSourceIdRef = useRef<string | null>(null)
  const dragTargetIdRef = useRef<string | null>(null)
  const dragInsertAfterRef = useRef(false)

  const finishPointerDrag = (commit: boolean) => {
    const sourceId = dragSourceIdRef.current
    const targetId = dragTargetIdRef.current
    if (commit && sourceId && targetId && sourceId !== targetId) {
      setAccounts((current) => {
        const service = current.find((account) => account.id === sourceId)
        if (!service) return current
        const serviceId = serviceOf(service)
        const ordered = current.filter((account) => serviceOf(account) === serviceId).sort((a, b) => a.order - b.order)
        const sourceIndex = ordered.findIndex((account) => account.id === sourceId)
        if (sourceIndex < 0 || !ordered.some((account) => account.id === targetId)) return current
        const [moved] = ordered.splice(sourceIndex, 1)
        const targetIndex = ordered.findIndex((account) => account.id === targetId)
        ordered.splice(targetIndex + (dragInsertAfterRef.current ? 1 : 0), 0, moved)
        const orderById = new Map(ordered.map((account, index) => [account.id, index]))
        return current.map((account) =>
          serviceOf(account) === serviceId ? { ...account, order: orderById.get(account.id) ?? account.order } : account
        )
      })
    }
    if (dragSourceRef.current && dragPointerIdRef.current !== null) {
      try {
        dragSourceRef.current.releasePointerCapture(dragPointerIdRef.current)
      } catch {
        /* already released */
      }
    }
    dragSourceRef.current = null
    dragPointerIdRef.current = null
    dragSourceIdRef.current = null
    dragTargetIdRef.current = null
    setDraggingId(null)
    setDragTargetId(null)
    setDragTargetAfter(false)
    setDragOrderIds(null)
  }

  useEffect(() => {
    if (!draggingId) return
    const accountAtPoint = (x: number, y: number) => {
      const candidates = Array.from(document.querySelectorAll<HTMLElement>("[data-account-id]"))
        .filter((element) => element.dataset.accountId !== dragSourceIdRef.current)
        .map((element) => ({ element, rect: element.getBoundingClientRect() }))
      const hit = candidates.find(({ rect }) => x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom)
      if (hit) return { id: hit.element.dataset.accountId || null, after: y > (hit.rect.top + hit.rect.bottom) / 2 }
      const nearest = candidates
        .map(({ element, rect }) => ({
          element,
          rect,
          distance: Math.abs((rect.top + rect.bottom) / 2 - y),
        }))
        .sort((a, b) => a.distance - b.distance)[0]
      if (!nearest) return null
      return { id: nearest.element.dataset.accountId || null, after: y > (nearest.rect.top + nearest.rect.bottom) / 2 }
    }

    const onMove = (event: PointerEvent) => {
      if (dragPointerIdRef.current !== event.pointerId) return
      event.preventDefault()
      const hit = accountAtPoint(event.clientX, event.clientY)
      const targetId = hit?.id || null
      dragInsertAfterRef.current = hit?.after || false
      dragTargetIdRef.current = targetId
      setDragTargetId(targetId)
      setDragTargetAfter(hit?.after || false)
      if (targetId)
        setDragOrderIds((current) => {
          const ids = current || serviceAccounts.map((account) => account.id)
          const from = ids.indexOf(dragSourceIdRef.current || "")
          const to = ids.indexOf(targetId)
          if (from < 0 || to < 0 || from === to) return ids
          const next = [...ids]
          const [moved] = next.splice(from, 1)
          const targetIndex = next.indexOf(targetId)
          next.splice(targetIndex + (dragInsertAfterRef.current ? 1 : 0), 0, moved)
          return next
        })
    }

    const onUp = (event: PointerEvent) => {
      if (dragPointerIdRef.current === event.pointerId) finishPointerDrag(true)
    }

    const onCancel = (event: PointerEvent) => {
      if (dragPointerIdRef.current === event.pointerId) finishPointerDrag(false)
    }

    window.addEventListener("pointermove", onMove, { passive: false })
    window.addEventListener("pointerup", onUp)
    window.addEventListener("pointercancel", onCancel)
    return () => {
      window.removeEventListener("pointermove", onMove)
      window.removeEventListener("pointerup", onUp)
      window.removeEventListener("pointercancel", onCancel)
    }
  }, [draggingId, serviceAccounts])

  const beginPointerDrag = (id: string, event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0 || view !== "accounts" || query.trim() || profileSort.key !== "manual") return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    dragSourceRef.current = event.currentTarget
    dragPointerIdRef.current = event.pointerId
    dragSourceIdRef.current = id
    dragTargetIdRef.current = null
    dragInsertAfterRef.current = false
    setDraggingId(id)
    setDragTargetId(null)
    setDragTargetAfter(false)
    setDragOrderIds(serviceAccounts.map((account) => account.id))
  }

  return {
    draggingId,
    dragTargetId,
    dragTargetAfter,
    dragOrderIds,
    clearDragOrder: () => setDragOrderIds(null),
    beginPointerDrag,
  }
}
