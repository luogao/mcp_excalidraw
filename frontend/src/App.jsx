import React, { useState, useEffect, useRef } from 'react'
import { Excalidraw, convertToExcalidrawElements, CaptureUpdateAction, exportToBlob } from '@excalidraw/excalidraw'
import JSZip from 'jszip'
import { saveAs } from 'file-saver'
import '@excalidraw/excalidraw/index.css'

// Helper function to clean elements for Excalidraw
const cleanElementForExcalidraw = (element) => {
  const {
    createdAt,
    updatedAt,
    version,
    ...cleanElement
  } = element;
  return cleanElement;
}

// Helper function to validate and fix element binding data
const validateAndFixBindings = (elements) => {
  const elementMap = new Map(elements.map(el => [el.id, el]));
  
  return elements.map(element => {
    const fixedElement = { ...element };
    
    // Validate and fix boundElements
    if (fixedElement.boundElements) {
      if (Array.isArray(fixedElement.boundElements)) {
        fixedElement.boundElements = fixedElement.boundElements.filter(binding => {
          // Ensure binding has required properties
          if (!binding || typeof binding !== 'object') return false;
          if (!binding.id || !binding.type) return false;
          
          // Ensure the referenced element exists
          const referencedElement = elementMap.get(binding.id);
          if (!referencedElement) return false;
          
          // Validate binding type
          if (!['text', 'arrow'].includes(binding.type)) return false;
          
          return true;
        });
        
        // Remove boundElements if empty
        if (fixedElement.boundElements.length === 0) {
          fixedElement.boundElements = null;
        }
      } else {
        // Invalid boundElements format, set to null
        fixedElement.boundElements = null;
      }
    }
    
    // Validate and fix containerId
    if (fixedElement.containerId) {
      const containerElement = elementMap.get(fixedElement.containerId);
      if (!containerElement) {
        // Container doesn't exist, remove containerId
        fixedElement.containerId = null;
      }
    }
    
    return fixedElement;
  });
}

function App() {
  const [excalidrawAPI, setExcalidrawAPI] = useState(null)
  const [isConnected, setIsConnected] = useState(false)
  const websocketRef = useRef(null)
  const [exporting, setExporting] = useState(false)
  const [exportMsg, setExportMsg] = useState('')
  
  // Sync state management
  const [syncStatus, setSyncStatus] = useState('idle') // idle, syncing, success, error
  const [lastSyncTime, setLastSyncTime] = useState(null)

  // WebSocket connection
  useEffect(() => {
    connectWebSocket()
    return () => {
      if (websocketRef.current) {
        websocketRef.current.close()
      }
    }
  }, [])

  // Load existing elements when Excalidraw API becomes available
  useEffect(() => {
    if (excalidrawAPI) {
      loadExistingElements()
      
      // Ensure WebSocket is connected for real-time updates
      if (!isConnected) {
        connectWebSocket()
      }
    }
  }, [excalidrawAPI, isConnected])

  const loadExistingElements = async () => {
    try {
      const response = await fetch('/api/elements')
      const result = await response.json()
      
      if (result.success && result.elements && result.elements.length > 0) {
        const cleanedElements = result.elements.map(cleanElementForExcalidraw)
        const convertedElements = convertToExcalidrawElements(cleanedElements, { regenerateIds: false })
        excalidrawAPI.updateScene({ elements: convertedElements })
      }
    } catch (error) {
      console.error('Error loading existing elements:', error)
    }
  }

  const connectWebSocket = () => {
    if (websocketRef.current && websocketRef.current.readyState === WebSocket.OPEN) {
      return
    }

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
    const wsUrl = `${protocol}//${window.location.host}`
    
    websocketRef.current = new WebSocket(wsUrl)
    
    websocketRef.current.onopen = () => {
      setIsConnected(true)
      
      if (excalidrawAPI) {
        setTimeout(loadExistingElements, 100)
      }
    }
    
    websocketRef.current.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data)
        // Handle export request from backend
        if (data && data.type === 'export_request' && data.requestId) {
          (async () => {
            try {
              const base64 = await window.exportBySelection(data.params || {})
              await fetch('/api/export/result', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ requestId: data.requestId, base64 })
              })
            } catch (err) {
              await fetch('/api/export/result', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ requestId: data.requestId, error: String(err?.message || err) })
              })
            }
          })()
          return
        }
        handleWebSocketMessage(data)
      } catch (error) {
        console.error('Error parsing WebSocket message:', error, event.data)
      }
    }
    
    websocketRef.current.onclose = (event) => {
      setIsConnected(false)
      
      // Reconnect after 3 seconds if not a clean close
      if (event.code !== 1000) {
        setTimeout(connectWebSocket, 3000)
      }
    }
    
    websocketRef.current.onerror = (error) => {
      console.error('WebSocket error:', error)
      setIsConnected(false)
    }
  }


  const handleWebSocketMessage = (data) => {
    if (!excalidrawAPI) {
      return
    }

    try {
      const currentElements = excalidrawAPI.getSceneElements()
      console.log('Current elements:', currentElements);

      switch (data.type) {
        case 'initial_elements':
          if (data.elements && data.elements.length > 0) {
            const cleanedElements = data.elements.map(cleanElementForExcalidraw)
            const validatedElements = validateAndFixBindings(cleanedElements)
            const convertedElements = convertToExcalidrawElements(validatedElements)
            excalidrawAPI.updateScene({ 
              elements: convertedElements,
              captureUpdate: CaptureUpdateAction.NEVER
            })
          }
          break
          
        case 'element_created':
          const cleanedNewElement = cleanElementForExcalidraw(data.element)
          const newElement = convertToExcalidrawElements([cleanedNewElement])
          const updatedElementsAfterCreate = [...currentElements, ...newElement]
          excalidrawAPI.updateScene({ 
            elements: updatedElementsAfterCreate,
            captureUpdate: CaptureUpdateAction.NEVER
          })
          break
          
        case 'element_updated':
          const cleanedUpdatedElement = cleanElementForExcalidraw(data.element)
          const convertedUpdatedElement = convertToExcalidrawElements([cleanedUpdatedElement])[0]
          const updatedElements = currentElements.map(el => 
            el.id === data.element.id ? convertedUpdatedElement : el
          )
          excalidrawAPI.updateScene({ 
            elements: updatedElements,
            captureUpdate: CaptureUpdateAction.NEVER
          })
          break
          
        case 'element_deleted':
          const filteredElements = currentElements.filter(el => el.id !== data.elementId)
          excalidrawAPI.updateScene({ 
            elements: filteredElements,
            captureUpdate: CaptureUpdateAction.NEVER
          })
          break
          
        case 'elements_batch_created':
          const cleanedBatchElements = data.elements.map(cleanElementForExcalidraw)
          const batchElements = convertToExcalidrawElements(cleanedBatchElements)
          const updatedElementsAfterBatch = [...currentElements, ...batchElements]
          excalidrawAPI.updateScene({ 
            elements: updatedElementsAfterBatch,
            captureUpdate: CaptureUpdateAction.NEVER
          })
          break
          
        case 'elements_synced':
          console.log(`Sync confirmed by server: ${data.count} elements`)
          // Sync confirmation already handled by HTTP response
          break
          
        case 'sync_status':
          console.log(`Server sync status: ${data.elementCount} elements`)
          break
          
        default:
          console.log('Unknown WebSocket message type:', data.type)
      }
    } catch (error) {
      console.error('Error processing WebSocket message:', error, data)
    }
  }

  // Data format conversion for backend
  const convertToBackendFormat = (element) => {
    return {
      ...element
    }
  }

  // Format sync time display
  const formatSyncTime = (time) => {
    if (!time) return ''
    return time.toLocaleTimeString('zh-CN', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    })
  }

  // Main sync function
  const syncToBackend = async () => {
    if (!excalidrawAPI) {
      console.warn('Excalidraw API not available')
      return
    }
    
    setSyncStatus('syncing')
    
    try {
      // 1. Get current elements
      const currentElements = excalidrawAPI.getSceneElements()
      console.log(`Syncing ${currentElements.length} elements to backend`)
      
      // 2. Filter out deleted elements
      const activeElements = currentElements.filter(el => !el.isDeleted)
      
      // 3. Convert to backend format
      const backendElements = activeElements.map(convertToBackendFormat)
      
      // 4. Send to backend
      const response = await fetch('/api/elements/sync', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          elements: backendElements,
          timestamp: new Date().toISOString()
        })
      })
      
      if (response.ok) {
        const result = await response.json()
        setSyncStatus('success')
        setLastSyncTime(new Date())
        console.log(`Sync successful: ${result.count} elements synced`)
        
        // Reset status after 2 seconds
        setTimeout(() => setSyncStatus('idle'), 2000)
      } else {
        const error = await response.json()
        setSyncStatus('error')
        console.error('Sync failed:', error.error)
      }
    } catch (error) {
      setSyncStatus('error')
      console.error('Sync error:', error)
    }
  }


  const clearCanvas = async () => {
    if (excalidrawAPI) {
      try {
        // Get all current elements and delete them from backend
        const response = await fetch('/api/elements')
        const result = await response.json()
        
        if (result.success && result.elements) {
          const deletePromises = result.elements.map(element => 
            fetch(`/api/elements/${element.id}`, { method: 'DELETE' })
          )
          await Promise.all(deletePromises)
        }
        
        // Clear the frontend canvas
        excalidrawAPI.updateScene({ 
          elements: [],
          captureUpdate: CaptureUpdateAction.IMMEDIATELY
        })
      } catch (error) {
        console.error('Error clearing canvas:', error)
        // Still clear frontend even if backend fails
        excalidrawAPI.updateScene({ 
          elements: [],
          captureUpdate: CaptureUpdateAction.IMMEDIATELY
        })
      }
    }
  }

  // ===== Export helpers =====
  const toFrameNumber = (text) => parseInt(text.slice(1), 10)

  const detectFrames = (sceneElements) => {
    const labels = sceneElements.filter(
      (e) => !e.isDeleted && e.type === 'text' && typeof e.text === 'string' && /^F\d{2}$/.test(e.text)
    )
    const borders = sceneElements.filter(
      (e) => !e.isDeleted && e.type === 'rectangle' && e.width === 110 && e.height === 130 && e.strokeColor === '#888888'
    )

    // map frameNum -> nearest border
    const borderByFrame = new Map()
    for (const label of labels) {
      const num = toFrameNumber(label.text)
      let best = null
      let bestB = null
      for (const b of borders) {
        const dx = (b.x || 0) - (label.x || 0)
        const dy = (b.y || 0) - (label.y || 0)
        const d = dx * dx + dy * dy
        if (best === null || d < best) {
          best = d
          bestB = b
        }
      }
      if (bestB) borderByFrame.set(num, bestB)
    }

    const frames = Array.from(borderByFrame.entries())
      .map(([num, rect]) => ({ num, rect }))
      .sort((a, b) => a.num - b.num)
    return frames
  }

  const assignElementsToFrames = (sceneElements) => {
    const labels = sceneElements.filter(
      (e) => !e.isDeleted && e.type === 'text' && typeof e.text === 'string' && /^F\d{2}$/.test(e.text)
    )
    const labelByNum = new Map(labels.map((l) => [toFrameNumber(l.text), l]))

    const nearestFrameNum = (e) => {
      let best = null
      let num = null
      for (const [n, l] of labelByNum.entries()) {
        const dx = (e.x || 0) - (l.x || 0)
        const dy = (e.y || 0) - (l.y || 0)
        const d = dx * dx + dy * dy
        if (best === null || d < best) {
          best = d
          num = n
        }
      }
      return num
    }

    const byFrame = new Map()
    for (const e of sceneElements) {
      if (e.isDeleted) continue
      const num = nearestFrameNum(e)
      if (!num) continue
      if (!byFrame.has(num)) byFrame.set(num, [])
      byFrame.get(num).push(e)
    }
    return byFrame
  }

  const exportFrameToBlob = async (elements, { scale = 2, background = 'transparent' } = {}) => {
    const files = excalidrawAPI?.getFiles ? excalidrawAPI.getFiles() : undefined
    const blob = await exportToBlob({
      elements,
      files,
      mimeType: 'image/png',
      quality: 1,
      appState: {
        exportBackground: background !== 'transparent',
        viewBackgroundColor: background === 'transparent' ? '#ffffff' : '#ffffff',
      },
      scale,
    })
    return blob
  }

  // Convert Blob to base64 for programmatic export via Puppeteer
  const blobToBase64 = (blob) =>
    new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onloadend = () => resolve(reader.result.split(',')[1])
      reader.onerror = reject
      reader.readAsDataURL(blob)
    })

  const exportAllFramesToZip = async ({ scale = 2, background = 'transparent' } = {}) => {
    if (!excalidrawAPI) return
    setExporting(true)
    setExportMsg('Exporting 60 PNG...')
    try {
      const scene = excalidrawAPI.getSceneElements()
      const frames = detectFrames(scene)
      const groups = assignElementsToFrames(scene)
      if (frames.length === 0) throw new Error('未识别到任何帧标签/边框')

      const zip = new JSZip()
      const folder = zip.folder('frames')
      for (const { num } of frames) {
        const elems = groups.get(num) || []
        if (elems.length === 0) continue
        const blob = await exportFrameToBlob(elems, { scale, background })
        const fname = `F${String(num).padStart(2, '0')}.png`
        folder.file(fname, blob)
      }
      const out = await zip.generateAsync({ type: 'blob' })
      saveAs(out, 'frames.zip')
      setExportMsg('导出完成：frames.zip')
    } catch (err) {
      console.error(err)
      setExportMsg(`导出失败：${err.message || String(err)}`)
    } finally {
      setExporting(false)
      setTimeout(() => setExportMsg(''), 4000)
    }
  }

  const blobToImage = (blob) =>
    new Promise((resolve, reject) => {
      const url = URL.createObjectURL(blob)
      const img = new Image()
      img.onload = () => {
        URL.revokeObjectURL(url)
        resolve(img)
      }
      img.onerror = (e) => {
        URL.revokeObjectURL(url)
        reject(e)
      }
      img.src = url
    })

  const exportSpritesheet = async ({ cols = 10, rows = 6, scale = 2, background = 'transparent' } = {}) => {
    if (!excalidrawAPI) return
    setExporting(true)
    setExportMsg('Exporting spritesheet...')
    try {
      const scene = excalidrawAPI.getSceneElements()
      const frames = detectFrames(scene)
      const groups = assignElementsToFrames(scene)
      if (frames.length === 0) throw new Error('未识别到任何帧标签/边框')

      // Use first frame border size as cell size reference
      const first = frames[0]
      const cellW = Math.round((first.rect?.width || 110) * scale)
      const cellH = Math.round((first.rect?.height || 130) * scale)

      const canvas = document.createElement('canvas')
      canvas.width = cellW * cols
      canvas.height = cellH * rows
      const ctx = canvas.getContext('2d')
      if (background !== 'transparent') {
        ctx.fillStyle = '#ffffff'
        ctx.fillRect(0, 0, canvas.width, canvas.height)
      }

      // Render each frame into a cell
      for (let i = 0; i < frames.length; i++) {
        const { num } = frames[i]
        const elems = groups.get(num) || []
        if (elems.length === 0) continue
        const blob = await exportFrameToBlob(elems, { scale, background })
        const img = await blobToImage(blob)
        const col = i % cols
        const row = Math.floor(i / cols)
        ctx.drawImage(img, col * cellW, row * cellH, cellW, cellH)
      }

      canvas.toBlob((finalBlob) => {
        if (finalBlob) {
          saveAs(finalBlob, 'spritesheet.png')
          setExportMsg('导出完成：spritesheet.png')
        } else {
          setExportMsg('导出失败：生成最终图片失败')
        }
      }, 'image/png')
    } catch (err) {
      console.error(err)
      setExportMsg(`导出失败：${err.message || String(err)}`)
    } finally {
      setExporting(false)
      setTimeout(() => setExportMsg(''), 4000)
    }
  }

  // Expose a window-level helper for headless export (used by backend Puppeteer)
  useEffect(() => {
    if (!excalidrawAPI) return
    window.exportSceneAsPng = async ({ scale = 2, background = 'transparent' } = {}) => {
      const elements = excalidrawAPI.getSceneElements().filter((el) => !el.isDeleted)
      const files = excalidrawAPI?.getFiles ? excalidrawAPI.getFiles() : undefined
      const blob = await exportToBlob({
        elements,
        files,
        mimeType: 'image/png',
        quality: 1,
        appState: {
          exportBackground: background !== 'transparent',
          viewBackgroundColor: background === 'transparent' ? '#ffffff' : '#ffffff'
        },
        scale
      })
      const base64 = await blobToBase64(blob)
      return base64
    }

    // Export selected by elementIds and/or frame numbers (union = true by default)
    window.exportBySelection = async ({ elementIds, frameNums, union = true, padding = 0, scale = 2, background = 'transparent' } = {}) => {
      const scene = excalidrawAPI.getSceneElements().filter((el) => !el.isDeleted)
      const byId = new Set(Array.isArray(elementIds) ? elementIds : [])

      // Frame-based selection using existing helpers
      const frames = detectFrames(scene)
      const groups = assignElementsToFrames(scene)
      const frameNumsSet = new Set(Array.isArray(frameNums) ? frameNums : [])

      const fromFrames = []
      if (frameNumsSet.size > 0) {
        for (const n of frameNumsSet) {
          const elems = groups.get(n) || []
          fromFrames.push(...elems)
        }
      }

      const fromIds = scene.filter((e) => byId.has(e.id))

      let selected
      if (byId.size && frameNumsSet.size) {
        if (union) {
          const map = new Map()
          for (const e of [...fromIds, ...fromFrames]) map.set(e.id, e)
          selected = Array.from(map.values())
        } else {
          const setIds = new Set(fromIds.map((e) => e.id))
          selected = fromFrames.filter((e) => setIds.has(e.id))
        }
      } else if (byId.size) {
        selected = fromIds
      } else if (frameNumsSet.size) {
        selected = fromFrames
      } else {
        throw new Error('No selection provided (elementIds or frameNums required)')
      }

      if (!selected || selected.length === 0) {
        throw new Error('Selected set is empty')
      }

      // NOTE: exportToBlob will crop to selection bbox. Padding not directly supported; keeping param for future.
      const files = excalidrawAPI?.getFiles ? excalidrawAPI.getFiles() : undefined
      const blob = await exportToBlob({
        elements: selected,
        files,
        mimeType: 'image/png',
        quality: 1,
        appState: {
          exportBackground: background !== 'transparent',
          viewBackgroundColor: background === 'transparent' ? '#ffffff' : '#ffffff'
        },
        scale
      })
      const base64 = await blobToBase64(blob)
      return base64
    }
  }, [excalidrawAPI])

  return (
    <div className="app">
      {/* Header */}
      <div className="header">
        <h1>Excalidraw Canvas</h1>
        <div className="controls">
          <div className="status">
            <div className={`status-dot ${isConnected ? 'status-connected' : 'status-disconnected'}`}></div>
            <span>{isConnected ? 'Connected' : 'Disconnected'}</span>
          </div>
          
          {/* Sync Controls */}
          <div className="sync-controls">
            <button 
              className={`btn-primary ${syncStatus === 'syncing' ? 'btn-loading' : ''}`}
              onClick={syncToBackend}
              disabled={syncStatus === 'syncing' || !excalidrawAPI}
            >
              {syncStatus === 'syncing' && <span className="spinner"></span>}
              {syncStatus === 'syncing' ? 'Syncing...' : 'Sync to Backend'}
            </button>
            
            {/* Sync Status */}
            <div className="sync-status">
              {syncStatus === 'success' && (
                <span className="sync-success">✅ Synced</span>
              )}
              {syncStatus === 'error' && (
                <span className="sync-error">❌ Sync Failed</span>
              )}
              {lastSyncTime && syncStatus === 'idle' && (
                <span className="sync-time">
                  Last sync: {formatSyncTime(lastSyncTime)}
                </span>
              )}
            </div>
          </div>
          
          <button className="btn-secondary" onClick={clearCanvas}>Clear Canvas</button>
          {/* Export Controls */}
          <div className="export-controls" style={{ marginLeft: 12, display: 'flex', gap: 8 }}>
            <button
              className={`btn-secondary ${exporting ? 'btn-loading' : ''}`}
              onClick={() => exportAllFramesToZip({ scale: 2, background: 'transparent' })}
              disabled={exporting || !excalidrawAPI}
            >
              {exporting ? 'Exporting...' : 'Export 60 PNG (ZIP)'}
            </button>
            <button
              className={`btn-secondary ${exporting ? 'btn-loading' : ''}`}
              onClick={() => exportSpritesheet({ cols: 10, rows: 6, scale: 2, background: 'transparent' })}
              disabled={exporting || !excalidrawAPI}
            >
              {exporting ? 'Exporting...' : 'Export Spritesheet (10×6)'}
            </button>
            {exportMsg && <span style={{ marginLeft: 8 }}>{exportMsg}</span>}
          </div>
        </div>
      </div>

      {/* Canvas Container */}
      <div className="canvas-container">
        <Excalidraw
          excalidrawAPI={(api) => setExcalidrawAPI(api)}
          initialData={{
            elements: [],
            appState: {
              theme: 'light',
              viewBackgroundColor: '#ffffff'
            }
          }}
        />
      </div>
    </div>
  )
}

export default App 