export default function DownloadNotice({ message, onDismiss }: { message: string; onDismiss: () => void }) {
  if (!message) return null
  return (
    <div className="download-notice" role="status">
      <span>{message}</span>
      <button type="button" className="icon-dismiss" aria-label="Dismiss download status" onClick={onDismiss}>
        ×
      </button>
    </div>
  )
}
