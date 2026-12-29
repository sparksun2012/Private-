import { Music, Pause, Play, Repeat, Repeat1, Shuffle, SkipBack, SkipForward, Volume2 } from 'lucide-react'
import { useMusic } from '../contexts/MusicContext'

function formatTime(sec: number): string {
  if (!sec || Number.isNaN(sec)) return '0:00'
  const m = Math.floor(sec / 60)
  const s = Math.floor(sec % 60)
  return `${m}:${s < 10 ? '0' : ''}${s}`
}

export function MiniMusicBar() {
  const {
    playlists,
    currentPlaylistId,
    currentTrack,
    playing,
    playMode,
    volume,
    currentTime,
    duration,
    errorMsg,
    selectPlaylist,
    togglePlay,
    playNext,
    playPrev,
    cyclePlayMode,
    seekTo,
    setVolume,
  } = useMusic()

  return (
    <div className="fixed bottom-0 left-0 right-0 z-30 border-t border-slate-200 bg-white/95 px-4 py-2 backdrop-blur lg:left-64">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-[200px] items-center gap-3">
          <div
            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${
              playing ? 'bg-brand-600 text-white' : 'bg-slate-100 text-slate-600'
            }`}
          >
            <Music className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className="truncate text-sm font-medium text-slate-900">
              {currentTrack ? currentTrack.title : '未选择曲目'}
            </div>
            <div className="truncate text-xs text-slate-500">
              {errorMsg ? (
                <span className="text-rose-600">{errorMsg}</span>
              ) : currentTrack ? (
                `${currentTrack.artist || '休息歌单'} · ${
                  currentTrack.source_type === 'builtin_noise'
                    ? '内置白噪音'
                    : currentTrack.source_type === 'local'
                      ? '本地曲库'
                      : '在线流'
                }`
              ) : (
                '支持上传歌曲、在线音频流或内置白噪音'
              )}
            </div>
          </div>
        </div>

        <div className="flex flex-1 flex-col items-center gap-1 max-w-md">
          <div className="flex items-center gap-3">
            <button
              onClick={playPrev}
              className="rounded-full p-1.5 text-slate-600 hover:bg-slate-100"
              title="上一首"
            >
              <SkipBack className="h-4 w-4" />
            </button>
            <button
              onClick={togglePlay}
              className="flex h-8 w-8 items-center justify-center rounded-full bg-brand-600 text-white shadow hover:bg-brand-700"
              title={playing ? '暂停' : '播放'}
            >
              {playing ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4 pl-0.5" />}
            </button>
            <button
              onClick={playNext}
              className="rounded-full p-1.5 text-slate-600 hover:bg-slate-100"
              title="下一首"
            >
              <SkipForward className="h-4 w-4" />
            </button>
            <button
              onClick={cyclePlayMode}
              className="rounded-full p-1.5 text-slate-500 hover:bg-slate-100"
              title={
                playMode === 'order'
                  ? '顺序循环（点击切单曲循环）'
                  : playMode === 'loop_one'
                    ? '单曲循环（点击切随机播放）'
                    : '随机播放（点击切顺序播放）'
              }
            >
              {playMode === 'loop_one' ? (
                <Repeat1 className="h-4 w-4 text-brand-600" />
              ) : playMode === 'shuffle' ? (
                <Shuffle className="h-4 w-4 text-brand-600" />
              ) : (
                <Repeat className="h-4 w-4" />
              )}
            </button>
          </div>

          {currentTrack?.source_type !== 'builtin_noise' && duration > 0 && (
            <div className="flex w-full items-center gap-2 text-[11px] text-slate-400">
              <span>{formatTime(currentTime)}</span>
              <input
                type="range"
                min={0}
                max={duration}
                value={currentTime}
                onChange={(e) => seekTo(Number(e.target.value))}
                className="h-1 flex-1 cursor-pointer accent-brand-600"
              />
              <span>{formatTime(duration)}</span>
            </div>
          )}
        </div>

        <div className="flex items-center gap-3">
          {playlists.length > 0 && (
            <select
              value={currentPlaylistId ?? ''}
              onChange={(e) => selectPlaylist(Number(e.target.value))}
              className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-xs text-slate-700"
            >
              {playlists.map((pl) => (
                <option key={pl.id} value={pl.id}>
                  {pl.name} ({pl.tracks.length})
                </option>
              ))}
            </select>
          )}
          <div className="hidden items-center gap-1.5 sm:flex">
            <Volume2 className="h-4 w-4 text-slate-400" />
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={volume}
              onChange={(e) => setVolume(Number(e.target.value))}
              className="h-1 w-20 cursor-pointer accent-brand-600"
            />
          </div>
        </div>
      </div>
    </div>
  )
}
