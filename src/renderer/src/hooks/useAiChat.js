import { useCallback, useEffect, useRef, useState } from 'react'

// Owns the AI-mode conversation. Both typed questions and Ctrl+Alt+S
// screenshots append to this one thread, so the capture pipeline borrows
// `appendMessage` from here rather than keeping a separate result slot.
//
// @param {Function} setStatus Clears the shared progress strip once a question
//   settles, so a status left behind by a capture doesn't linger under the chat.
export function useAiChat(setStatus) {
  const [messages, setMessages] = useState([])
  // Set while a typed question is awaiting a reply. Deliberately separate
  // from the capture lock: chatting never touches the screen, so it must not
  // block (or be blocked by) a capture.
  const [isAsking, setIsAsking] = useState(false)

  // React batches state updates, so a second send in the same tick would
  // still see `isAsking === false` and fire a duplicate request. A ref flips
  // synchronously and actually blocks that.
  const isAskingRef = useRef(false)
  // Lets sendMessage read the thread without depending on it — otherwise the
  // callback would get a new identity per message and defeat ChatPanel's memo.
  const messagesRef = useRef(messages)
  useEffect(() => {
    messagesRef.current = messages
  }, [messages])

  const appendMessage = useCallback((message) => {
    setMessages((thread) => [
      ...thread,
      {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        ...message
      }
    ])
  }, [])

  const clearChat = useCallback(() => setMessages([]), [])

  // Sends the thread so far as context so follow-ups like "explain that
  // differently" resolve against the last answer instead of arriving with no
  // referent. Error bubbles are excluded — replaying them as assistant turns
  // would teach the model to imitate failure messages.
  const sendMessage = useCallback(
    async (text) => {
      if (isAskingRef.current) return
      const history = messagesRef.current
        .filter((m) => !m.isError && m.content)
        .map((m) => ({ role: m.role, content: m.content }))
      appendMessage({ role: 'user', content: text })
      isAskingRef.current = true
      setIsAsking(true)
      try {
        const result = await window.api.chatAnswer(text, history)
        if (result?.error) {
          appendMessage({ role: 'assistant', content: result.error, isError: true })
          return
        }
        appendMessage({
          role: 'assistant',
          content: result.answer,
          source: result.source,
          model: result.model
        })
      } catch (error) {
        console.error('AI chat failed:', error)
        appendMessage({ role: 'assistant', content: error.message, isError: true })
      } finally {
        isAskingRef.current = false
        setIsAsking(false)
        setStatus(null)
      }
    },
    [appendMessage, setStatus]
  )

  return { messages, isAsking, appendMessage, clearChat, sendMessage }
}
