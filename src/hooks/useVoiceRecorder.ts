import { useCallback, useEffect, useRef, useState } from 'react';
import { postJson } from '../utils/api';

interface UseVoiceRecorderOptions {
  targetExpression?: string;
  maxDurationSeconds?: number;
  onTranscript: (text: string) => void;
}

const PREFERRED_MIME_TYPES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/mp4',
  'audio/ogg;codecs=opus',
  'audio/ogg',
];

function pickSupportedMimeType(): string {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return '';
  }
  for (const candidate of PREFERRED_MIME_TYPES) {
    try {
      if (MediaRecorder.isTypeSupported(candidate)) {
        return candidate;
      }
    } catch {
      // try next
    }
  }
  return '';
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(new Error('音频读取失败，请重试。'));
    reader.readAsDataURL(blob);
  });
}

export function useVoiceRecorder({
  targetExpression,
  maxDurationSeconds = 30,
  onTranscript,
}: UseVoiceRecorderOptions) {
  const [isListening, setIsListening] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [speechError, setSpeechError] = useState<string | null>(null);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);
  const startedAtRef = useRef<number>(0);
  const cancelledRef = useRef<boolean>(false);
  const onTranscriptRef = useRef(onTranscript);
  const targetExpressionRef = useRef(targetExpression);

  useEffect(() => {
    onTranscriptRef.current = onTranscript;
  }, [onTranscript]);

  useEffect(() => {
    targetExpressionRef.current = targetExpression;
  }, [targetExpression]);

  const stopTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const releaseStream = useCallback(() => {
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch {
          // ignore
        }
      });
      mediaStreamRef.current = null;
    }
  }, []);

  const cancelVoiceRecording = useCallback(() => {
    cancelledRef.current = true;
    stopTimer();
    const recorder = mediaRecorderRef.current;
    mediaRecorderRef.current = null;
    if (recorder && recorder.state !== 'inactive') {
      try {
        recorder.stop();
      } catch {
        // ignore
      }
    }
    releaseStream();
    chunksRef.current = [];
    setIsListening(false);
    setIsTranscribing(false);
    setRecordingSeconds(0);
    setSpeechError(null);
  }, [releaseStream, stopTimer]);

  useEffect(() => {
    return () => {
      cancelVoiceRecording();
    };
  }, [cancelVoiceRecording]);

  const stopVoiceRecording = useCallback(() => {
    stopTimer();
    const recorder = mediaRecorderRef.current;
    if (recorder && recorder.state !== 'inactive') {
      try {
        recorder.stop();
      } catch {
        releaseStream();
        setIsListening(false);
      }
    } else {
      releaseStream();
      setIsListening(false);
    }
  }, [releaseStream, stopTimer]);

  const startVoiceRecording = useCallback(async () => {
    if (isTranscribing) return;
    setSpeechError(null);

    if (
      typeof window === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== 'function' ||
      typeof MediaRecorder === 'undefined'
    ) {
      setSpeechError('当前环境不支持麦克风录音，请使用 HTTPS 浏览器访问或直接键盘输入。');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;
      cancelledRef.current = false;
      chunksRef.current = [];

      const preferredMime = pickSupportedMimeType();
      const recorder = preferredMime
        ? new MediaRecorder(stream, { mimeType: preferredMime })
        : new MediaRecorder(stream);

      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (event: BlobEvent) => {
        if (event.data && event.data.size > 0) {
          chunksRef.current.push(event.data);
        }
      };

      recorder.onerror = () => {
        stopTimer();
        releaseStream();
        mediaRecorderRef.current = null;
        setIsListening(false);
        setSpeechError('录音过程出现异常，请重试或直接键盘输入。');
      };

      recorder.onstop = async () => {
        stopTimer();
        releaseStream();
        mediaRecorderRef.current = null;
        setIsListening(false);

        if (cancelledRef.current) {
          chunksRef.current = [];
          return;
        }

        const elapsedMs = Date.now() - startedAtRef.current;
        const actualMime =
          (recorder.mimeType || preferredMime || 'audio/webm').split(';')[0].trim() ||
          'audio/webm';
        const audioBlob = new Blob(chunksRef.current, { type: actualMime });
        chunksRef.current = [];

        if (elapsedMs < 350 || audioBlob.size < 400) {
          setSpeechError('录音时间太短，请点击后大声说出完整句子再点击结束。');
          return;
        }

        setIsTranscribing(true);
        try {
          const audioBase64 = await blobToBase64(audioBlob);
          const data = await postJson<{ text?: string }>('/api/transcribe-audio', {
            audioBase64,
            mimeType: actualMime,
            targetExpression: targetExpressionRef.current || '',
          });

          if (cancelledRef.current) return;

          const text = typeof data?.text === 'string' ? data.text.trim() : '';
          if (!text) {
            setSpeechError('未识别到清晰语音，请靠近麦克风重新说一遍。');
          } else {
            onTranscriptRef.current(text);
          }
        } catch (err: any) {
          if (!cancelledRef.current) {
            setSpeechError(err?.message || '语音转写服务暂时不可用，可直接键盘输入。');
          }
        } finally {
          if (!cancelledRef.current) {
            setIsTranscribing(false);
          }
        }
      };

      startedAtRef.current = Date.now();
      setRecordingSeconds(0);
      setIsListening(true);
      recorder.start();

      timerRef.current = window.setInterval(() => {
        const secs = Math.floor((Date.now() - startedAtRef.current) / 1000);
        setRecordingSeconds(secs);
        if (secs >= maxDurationSeconds) {
          stopVoiceRecording();
        }
      }, 250);
    } catch (err: any) {
      releaseStream();
      setIsListening(false);
      const name = String(err?.name || '');
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
        setSpeechError('麦克风权限未开启，请在浏览器地址栏允许麦克风权限后再试。');
      } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        setSpeechError('未检测到可用麦克风设备，请检查连接或直接键盘输入。');
      } else if (name === 'NotReadableError' || name === 'TrackStartError') {
        setSpeechError('麦克风正被其他应用占用，请关闭占用程序后重试。');
      } else {
        setSpeechError('无法启动麦克风录音，请重试或直接键盘输入。');
      }
    }
  }, [isTranscribing, maxDurationSeconds, releaseStream, stopTimer, stopVoiceRecording]);

  const toggleVoiceRecording = useCallback(() => {
    if (isTranscribing) return;
    if (isListening) {
      stopVoiceRecording();
    } else {
      void startVoiceRecording();
    }
  }, [isListening, isTranscribing, startVoiceRecording, stopVoiceRecording]);

  return {
    isListening,
    isTranscribing,
    recordingSeconds,
    speechError,
    setSpeechError,
    toggleVoiceRecording,
    cancelVoiceRecording,
  };
}
