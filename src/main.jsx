import React from 'react'
import ReactDOM from 'react-dom/client'
import { loader } from '@monaco-editor/react'
import App from './App.jsx'
import './index.css'

loader.config({ paths: { vs: new URL(import.meta.env.BASE_URL + 'vendor/monaco/vs', document.baseURI).href } })

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)
