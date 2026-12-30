"""Standard-library contract tests, no real model download/inference or external network."""
import importlib.util
import io
import json
from pathlib import Path
import struct
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import urllib.error
import urllib.request
import wave

spec = importlib.util.spec_from_file_location("interview_speech", Path(__file__).with_name("server.py"))
speech = importlib.util.module_from_spec(spec)
spec.loader.exec_module(speech)


class FakeVoice:
    def __init__(self, timing=None):
        self.timing = timing
        self.requests = []

    def synthesize_wav(self, text, output, include_alignments=False):
        self.requests.append(include_alignments)
        output.setnchannels(1)
        output.setsampwidth(2)
        output.setframerate(16000)
        output.writeframes(b"\0\0" * 160)
        return self.timing if include_alignments else None


def alignment(symbol, count):
    return SimpleNamespace(phoneme=symbol, num_samples=count)


class SpeechContractTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        speech.KEY = "synthetic-private-test-key-not-for-deployment"
        speech.WHISPER = object()
        cls.original_transcribe = speech.transcribe
        speech.transcribe = lambda audio, language: json.dumps({"text": "Synthetic answer", "draft": True}).encode()
        cls.server = speech.ThreadingHTTPServer(("127.0.0.1", 0), speech.Handler)
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join()
        speech.transcribe = cls.original_transcribe

    def request(self, path, body=b"audio", key=None, language="en"):
        request = urllib.request.Request("http://127.0.0.1:%d%s" % (self.server.server_port, path), data=body,
                                         headers={"X-Speech-Key": speech.KEY if key is None else key, "X-Language": language})
        try:
            response = urllib.request.urlopen(request, timeout=3)
        except urllib.error.HTTPError as error:
            response = error
        with response:
            return response.status, response.read()

    def test_unauthorized_request_cannot_run_speech(self):
        self.assertEqual(401, self.request("/transcribe", key="incorrect")[0])

    def test_transcript_is_explicitly_draft(self):
        status, body = self.request("/transcribe")
        self.assertEqual(200, status)
        self.assertTrue(json.loads(body)["draft"])

    def test_busy_does_not_queue_unbounded_generations(self):
        speech.SLOT.acquire()
        try:
            self.assertEqual(429, self.request("/transcribe")[0])
        finally:
            speech.SLOT.release()

    def test_invalid_language_is_not_a_cloud_fallback(self):
        self.assertEqual(400, self.request("/transcribe", language="xx")[0])

    def test_missing_voice_returns_failure_not_fake_audio(self):
        speech.VOICES.clear()
        self.assertEqual(422, self.request("/synthesize", b'{"text":"Question"}')[0])

    def test_service_error_does_not_leak_document_or_secret(self):
        original = speech.transcribe
        def failing(*_):
            raise RuntimeError("private candidate content and secret")
        speech.transcribe = failing
        try:
            status, body = self.request("/transcribe")
            self.assertEqual(503, status)
            self.assertNotIn(b"private candidate", body)
        finally:
            speech.transcribe = original

    def test_tts_produces_wave_with_a_mock_local_voice(self):
        speech.VOICES["en"] = FakeVoice()
        status, body = self.request("/synthesize", b'{"text":"Question"}')
        self.assertEqual(200, status)
        with wave.open(io.BytesIO(body)) as audio:
            self.assertEqual(16000, audio.getframerate())

    @patch.object(speech, "ALIGNMENTS", True)
    def test_timing_uses_cumulative_samples_and_keeps_audio_intact(self):
        voice = FakeVoice([alignment("f", 23), alignment("e", 0),
                           alignment("ɜ", 33), alignment(" ", 104)])
        speech.VOICES["en"] = voice
        status, plain = self.request("/synthesize", b'{"text":"First"}')
        self.assertEqual(status, 200)
        status, timed = self.request("/synthesize", b'{"text":"First","lipSync":"v1"}')
        self.assertEqual(status, 200)
        self.assertEqual([False, True], voice.requests)
        self.assertEqual(plain[:4], timed[:4])
        self.assertEqual(plain[8:], timed[8:len(plain)])
        self.assertEqual(len(timed) - 8, struct.unpack_from("<I", timed, 4)[0])
        kind, size = struct.unpack_from("<4sI", timed, len(plain))
        self.assertEqual(b"fvm1", kind)
        payload = timed[len(plain) + 8:]
        self.assertEqual('[[1,"f"],[4,"ɜ"],[10," "]]'.encode(), payload[:size])
        self.assertEqual(b"\0" * (size % 2), payload[size:])
        self.assertEqual(0, len(timed) % 2)
        with wave.open(io.BytesIO(timed)) as audio:
            self.assertEqual(160, audio.getnframes())
            self.assertEqual(b"\0\0" * 160, audio.readframes(161))

    def test_legacy_disabled_and_unauthorized_requests_do_not_request_alignment(self):
        voice = FakeVoice([alignment("ʃ", 160)])
        speech.VOICES["en"] = voice
        request = b'{"text":"Question","lipSync":"v1"}'
        self.assertEqual(401, self.request("/synthesize", request, key="incorrect")[0])
        plain = self.request("/synthesize", b'{"text":"Question"}')
        self.assertEqual(plain, self.request("/synthesize", b'{"text":"Question","lipSync":"v2"}'))
        with patch.object(speech, "ALIGNMENTS", False):
            self.assertEqual(plain, self.request("/synthesize", request))
        self.assertEqual([False, False, False], voice.requests)

    @patch.object(speech, "ALIGNMENTS", True)
    def test_partial_invalid_or_oversized_timing_falls_back_to_plain_wave(self):
        voice = FakeVoice()
        speech.VOICES["en"] = voice
        plain = speech.synthesize("Question", "en")
        for timing in (None, [], [alignment("a", 80)], [alignment("m", 161)],
                       [alignment("e", -1)], [alignment("", 160)], [object()]):
            voice.timing = timing
            self.assertEqual(plain, speech.synthesize("Question", "en", True))
        self.assertEqual(plain, speech.append_timing(plain, [[1, "f"]] * 8193))
        self.assertEqual(plain, speech.append_timing(plain, [[10, "x" * (256 * 1024)]]))
        with patch.object(speech, "MAX_AUDIO", len(plain)):
            self.assertEqual(plain, speech.append_timing(plain, [[10, "n"]]))


if __name__ == "__main__":
    unittest.main()
