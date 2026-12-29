import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'
import { apiRequest, buildStreamUrl, PlaylistItem, TrackItem } from '../api/client'
import { useAuth } from './AuthContext'

export type PlayMode = 'order' | 'loop_one' | 'shuffle'

interface MusicContextValue {
  playlists: PlaylistItem[]
  currentPlaylistId: number | null
  currentTrack: TrackItem | null
  playing: boolean
  playMode: PlayMode
  volume: number
  currentTime: number
  duration: number
  errorMsg: string
  refreshPlaylists: () => Promise<void>
  selectPlaylist: (playlistId: number) => void
  setPlaylistRole: (playlistId: number, role: 'focus' | 'rest') => Promise<void>
  playTrack: (track: TrackItem) => void
  togglePlay: () => void
  playNext: () => void
  playPrev: () => void
  cyclePlayMode: () => void
  seekTo: (sec: number) => void
  setVolume: (val: number) => void
  switchToFocusDefault: () => void
  switchToRestDefault: () => void
  playChime: () => void
}

const MusicContext = createContext<MusicContextValue | null>(null)

export function MusicProvider({ children }: { children: React.ReactNode }) {
  const { authenticated } = useAuth()
  const [playlists, setPlaylists] = useState<PlaylistItem[]>([])
  const [currentPlaylistId, setCurrentPlaylistId] = useState<number | null>(null)
  const [currentTrack, setCurrentTrack] = useState<TrackItem | null>(null)
  const [playing, setPlaying] = useState(false)
  const [playMode, setPlayMode] = useState<PlayMode>('order')
  const [volume, setVolumeState] = useState(0.6)
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [errorMsg, setErrorMsg] = useState('')

  const audioRef = useRef<HTMLAudioElement | null>(null)
  const noiseCtxRef = useRef<AudioContext | null>(null)
  const noiseGainRef = useRef<GainNode | null>(null)
  const noiseSrcRef = useRef<AudioBufferSourceNode | null>(null)

  const stopBuiltinNoise = useCallback(() => {
    try {
      noiseSrcRef.current?.stop()
    } catch {
      // ignore
    }
    noiseSrcRef.current = null
    if (noiseCtxRef.current && noiseCtxRef.current.state !== 'closed') {
      noiseCtxRef.current.close().catch(() => {})
    }
    noiseCtxRef.current = null
    noiseGainRef.current = null
  }, [])

  const playChime = useCallback(() => {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
    if (!AudioCtx) return
    try {
      const ctx = new AudioCtx()
      const notes = [523.25, 659.25] // C5 -> E5 温和提示和弦
      notes.forEach((freq, idx) => {
        const osc = ctx.createOscillator()
        const gain = ctx.createGain()
        osc.type = 'sine'
        osc.frequency.value = freq
        const start = ctx.currentTime + idx * 0.14
        gain.gain.setValueAtTime(0.001, start)
        gain.gain.exponentialRampToValueAtTime(0.12, start + 0.04)
        gain.gain.exponentialRampToValueAtTime(0.001, start + 0.45)
        osc.connect(gain)
        gain.connect(ctx.destination)
        osc.start(start)
        osc.stop(start + 0.46)
      })
      window.setTimeout(() => ctx.close().catch(() => {}), 1000)
    } catch {
      // ignore
    }
  }, [])

  const startBuiltinNoise = useCallback(
    (kindUrl: string, vol: number) => {
      stopBuiltinNoise()
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
      if (!AudioCtx) {
        setErrorMsg('当前浏览器不支持 Web Audio 白噪音合成')
        return
      }
      const ctx = new AudioCtx()
      const bufferSize = ctx.sampleRate * 3
      const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate)
      const data = buffer.getChannelData(0)

      let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0
      for (let i = 0; i < bufferSize; i++) {
        const white = Math.random() * 2 - 1
        b0 = 0.99886 * b0 + white * 0.0555179
        b1 = 0.99332 * b1 + white * 0.0750759
        b2 = 0.96900 * b2 + white * 0.1538520
        b3 = 0.86650 * b3 + white * 0.3104856
        b4 = 0.55000 * b4 + white * 0.5329522
        b5 = -0.7616 * b5 - white * 0.0168980
        let sample = b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362
        b6 = white * 0.115926
        sample *= kindUrl.includes('breeze') ? 0.035 : kindUrl.includes('rain') ? 0.05 : 0.04
        data[i] = sample
      }

      const source = ctx.createBufferSource()
      source.buffer = buffer
      source.loop = true

      const filter = ctx.createBiquadFilter()
      filter.type = 'lowpass'
      filter.frequency.value = kindUrl.includes('breeze') ? 450 : kindUrl.includes('rain') ? 1600 : 1100

      const gain = ctx.createGain()
      gain.gain.value = vol

      source.connect(filter)
      filter.connect(gain)
      gain.connect(ctx.destination)
      source.start()

      noiseCtxRef.current = ctx
      noiseGainRef.current = gain
      noiseSrcRef.current = source
    },
    [stopBuiltinNoise],
  )

  const refreshPlaylists = useCallback(async () => {
    if (!authenticated) return
    try {
      const res = await apiRequest<{ items: PlaylistItem[] }>('/api/music/playlists')
      setPlaylists(res.items)
      if (res.items.length > 0 && currentPlaylistId === null) {
        const def = res.items.find((p) => p.is_focus_default) || res.items[0]
        setCurrentPlaylistId(def.id)
        if (!currentTrack && def.tracks.length > 0) {
          setCurrentTrack(def.tracks[0])
        }
      }
    } catch {
      // ignore initial errors
    }
  }, [authenticated, currentPlaylistId, currentTrack])

  useEffect(() => {
    refreshPlaylists()
  }, [refreshPlaylists])

  useEffect(() => {
    const audio = new Audio()
    audio.volume = volume
    audioRef.current = audio

    const onTimeUpdate = () => setCurrentTime(audio.currentTime || 0)
    const onDuration = () => setDuration(audio.duration || 0)
    const onError = () => {
      setPlaying(false)
      setErrorMsg('该音频流暂不可访问或格式不受浏览器支持')
    }
    audio.addEventListener('timeupdate', onTimeUpdate)
    audio.addEventListener('loadedmetadata', onDuration)
    audio.addEventListener('error', onError)

    return () => {
      audio.pause()
      audio.removeEventListener('timeupdate', onTimeUpdate)
      audio.removeEventListener('loadedmetadata', onDuration)
      audio.removeEventListener('error', onError)
      stopBuiltinNoise()
    }
  }, [stopBuiltinNoise])

  const playTrack = useCallback(
    (track: TrackItem) => {
      setErrorMsg('')
      setCurrentTrack(track)
      setCurrentPlaylistId(track.playlist_id)
      const audio = audioRef.current
      if (audio) {
        audio.pause()
      }
      stopBuiltinNoise()

      if (track.source_type === 'builtin_noise') {
        startBuiltinNoise(track.stream_url, volume)
        setPlaying(true)
        setCurrentTime(0)
        setDuration(0)
        return
      }

      if (!audio) return
      const src = track.source_type === 'local' ? buildStreamUrl(track.id) : track.stream_url
      audio.src = src
      audio.volume = volume
      audio
        .play()
        .then(() => setPlaying(true))
        .catch(() => {
          setPlaying(false)
          setErrorMsg('请点击播放按钮授权浏览器播放音频')
        })
    },
    [startBuiltinNoise, stopBuiltinNoise, volume],
  )

  const currentTracks =
    playlists.find((p) => p.id === currentPlaylistId)?.tracks || playlists[0]?.tracks || []

  const playNext = useCallback(() => {
    if (currentTracks.length === 0) return
    if (playMode === 'loop_one' && currentTrack) {
      playTrack(currentTrack)
      return
    }
    if (playMode === 'shuffle' && currentTracks.length > 1) {
      const candidates = currentTracks.filter((t) => t.id !== currentTrack?.id)
      const picked = candidates[Math.floor(Math.random() * candidates.length)]
      playTrack(picked)
      return
    }
    const idx = currentTracks.findIndex((t) => t.id === currentTrack?.id)
    const next = currentTracks[(idx + 1) % currentTracks.length]
    playTrack(next)
  }, [currentTrack, currentTracks, playMode, playTrack])

  useEffect(() => {
    const audio = audioRef.current
    if (!audio) return
    const onEnded = () => playNext()
    audio.addEventListener('ended', onEnded)
    return () => audio.removeEventListener('ended', onEnded)
  }, [playNext])

  const playPrev = useCallback(() => {
    if (currentTracks.length === 0) return
    const idx = currentTracks.findIndex((t) => t.id === currentTrack?.id)
    const prev = currentTracks[(idx - 1 + currentTracks.length) % currentTracks.length]
    playTrack(prev)
  }, [currentTrack, currentTracks, playTrack])

  const togglePlay = () => {
    if (!currentTrack) {
      if (currentTracks.length > 0) playTrack(currentTracks[0])
      return
    }
    if (playing) {
      audioRef.current?.pause()
      stopBuiltinNoise()
      setPlaying(false)
    } else {
      playTrack(currentTrack)
    }
  }

  const cyclePlayMode = () => {
    setPlayMode((m) => (m === 'order' ? 'loop_one' : m === 'loop_one' ? 'shuffle' : 'order'))
  }

  const seekTo = (sec: number) => {
    if (audioRef.current && currentTrack?.source_type !== 'builtin_noise') {
      audioRef.current.currentTime = sec
      setCurrentTime(sec)
    }
  }

  const setVolume = (val: number) => {
    const clamped = Math.max(0, Math.min(1, val))
    setVolumeState(clamped)
    if (audioRef.current) audioRef.current.volume = clamped
    if (noiseGainRef.current) noiseGainRef.current.gain.value = clamped
  }

  const selectPlaylist = (playlistId: number) => {
    setCurrentPlaylistId(playlistId)
  }

  const setPlaylistRole = async (playlistId: number, role: 'focus' | 'rest') => {
    await apiRequest(`/api/music/playlists/${playlistId}/role`, {
      method: 'PUT',
      body: JSON.stringify({ role }),
    })
    await refreshPlaylists()
  }

  const switchToFocusDefault = useCallback(() => {
    const focusPl = playlists.find((p) => p.is_focus_default && p.tracks.length > 0) || playlists[0]
    if (focusPl && focusPl.tracks.length > 0) {
      playTrack(focusPl.tracks[0])
    }
  }, [playlists, playTrack])

  const switchToRestDefault = useCallback(() => {
    const restPl =
      playlists.find((p) => p.is_rest_default && p.tracks.length > 0) ||
      playlists.find((p) => !p.is_focus_default && p.tracks.length > 0) ||
      playlists[0]
    if (restPl && restPl.tracks.length > 0) {
      playTrack(restPl.tracks[0])
    }
  }, [playlists, playTrack])

  return (
    <MusicContext.Provider
      value={{
        playlists,
        currentPlaylistId,
        currentTrack,
        playing,
        playMode,
        volume,
        currentTime,
        duration,
        errorMsg,
        refreshPlaylists,
        selectPlaylist,
        setPlaylistRole,
        playTrack,
        togglePlay,
        playNext,
        playPrev,
        cyclePlayMode,
        seekTo,
        setVolume,
        switchToFocusDefault,
        switchToRestDefault,
        playChime,
      }}
    >
      {children}
    </MusicContext.Provider>
  )
}

export function useMusic() {
  const ctx = useContext(MusicContext)
  if (!ctx) throw new Error('useMusic must be used within MusicProvider')
  return ctx
}
