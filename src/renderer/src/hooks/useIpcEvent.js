import { useEffect, useRef } from 'react'

/**
 * Subscribes to a main-process IPC channel for the lifetime of the component.
 *
 * The handler is kept in a ref and re-read on each event, so passing an inline
 * arrow function here does NOT resubscribe on every render, and the handler
 * never closes over stale state. That's the manual "ref dance" this file
 * replaces — it was repeated verbatim for every progress and trigger channel.
 *
 * @param {string}   channel IPC channel name, e.g. 'ai-progress'.
 * @param {Function} handler Called as (event, ...args) for each message.
 */
export function useIpcEvent(channel, handler) {
  const handlerRef = useRef(handler)
  // Updated in an effect rather than during render, per the rules of hooks.
  useEffect(() => {
    handlerRef.current = handler
  })
  useEffect(() => {
    const listener = (...args) => handlerRef.current?.(...args)
    window.electron.ipcRenderer.on(channel, listener)
    return () => window.electron.ipcRenderer.removeListener(channel, listener)
  }, [channel])
}
