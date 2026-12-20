import React from "react"
import { createRoot } from "react-dom/client"
import App from "./App"
import { startThreadsClock } from "./affiliate/threadsClock"
import "./styles/workspace.css"

// scheduled Threads posts of the Affiliate menu are sent by Flowpilot itself while it runs
startThreadsClock()

createRoot(document.getElementById("root")!).render(<React.StrictMode><App /></React.StrictMode>)
