/**
 * OpenAI Speech Adapter for Jambonz
 * Bridges Jambonz WebSocket audio streams to OpenAI REST APIs
 * 
 * STT: Buffers streaming audio, detects silence, sends to Whisper
 * TTS: Proxies text-to-speech requests with audio format conversion
 */

const WebSocket = require('ws');
const http = require('http');
const { OpenAI } = require('openai');
const { PassThrough } = require('stream');
const fs = require('fs');
const path = require('path');
const os = require('os');

// Configuration
const config = {
  port: process.env.PORT || 3000,
  wsPort: process.env.WS_PORT || 3001,
  openaiApiKey: process.env.OPENAI_API_KEY,
  silenceThreshold: 500, // ms of silence to trigger transcription
  sampleRate: 8000,
  channels: 1
};

const openai = new OpenAI({
  apiKey: config.openaiApiKey
});

const tmpDir = os.tmpdir();

/**
 * STT WebSocket Server
 * Accepts linear16 PCM audio from Jambonz, buffers until silence detected,
 * converts to WAV, and sends to OpenAI Whisper
 */
const wss = new WebSocket.Server({ port: config.wsPort });

wss.on('connection', (ws, req) => {
  console.log('[STT] Client connected');
  
  let audioBuffer = Buffer.alloc(0);
  let silenceTimer = null;
  let isProcessing = false;
  
  const url = new URL(req.url, `http://${req.headers.host}`);
  const language = url.searchParams.get('language') || 'en';
  
  ws.on('message', async (data) => {
    if (isProcessing) return;
    
    if (Buffer.isBuffer(data)) {
      audioBuffer = Buffer.concat([audioBuffer, data]);
      
      if (silenceTimer) clearTimeout(silenceTimer);
      
      silenceTimer = setTimeout(() => {
        processTranscription(language);
      }, config.silenceThreshold);
    }
  });
  
  async function processTranscription(lang) {
    if (audioBuffer.length === 0) return;
    isProcessing = true;
    
    const tmpFile = path.join(tmpDir, `jambonz-${Date.now()}.wav`);
    
    try {
      // Create WAV header + PCM data
      const wavBuffer = createWavBuffer(audioBuffer, config.sampleRate, config.channels);
      fs.writeFileSync(tmpFile, wavBuffer);
      
      const transcription = await openai.audio.transcriptions.create({
        file: fs.createReadStream(tmpFile),
        model: 'whisper-1',
        language: lang,
        response_format: 'json'
      });
      
      ws.send(JSON.stringify({
        type: 'transcription',
        text: transcription.text,
        confidence: 1.0,
        is_final: true
      }));
      
      audioBuffer = Buffer.alloc(0);
      
    } catch (error) {
      console.error('[STT] Transcription error:', error);
      ws.send(JSON.stringify({
        type: 'error',
        error: error.message
      }));
    } finally {
      if (fs.existsSync(tmpFile)) {
        fs.unlinkSync(tmpFile);
      }
      isProcessing = false;
    }
  }
  
  ws.on('close', () => {
    console.log('[STT] Client disconnected');
    if (silenceTimer) clearTimeout(silenceTimer);
  });
  
  ws.on('error', (err) => {
    console.error('[STT] WebSocket error:', err);
  });
});

/**
 * Create WAV buffer from raw PCM
 */
function createWavBuffer(pcmBuffer, sampleRate, channels) {
  const bitsPerSample = 16;
  const byteRate = sampleRate * channels * (bitsPerSample / 8);
  const blockAlign = channels * (bitsPerSample / 8);
  const dataSize = pcmBuffer.length;
  const headerSize = 44;
  
  const buffer = Buffer.alloc(headerSize + dataSize);
  
  // RIFF header
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8);
  
  // fmt chunk
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16); // chunk size
  buffer.writeUInt16LE(1, 20);  // PCM format
  buffer.writeUInt16LE(channels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(byteRate, 28);
  buffer.writeUInt16LE(blockAlign, 32);
  buffer.writeUInt16LE(bitsPerSample, 34);
  
  // data chunk
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataSize, 40);
  pcmBuffer.copy(buffer, 44);
  
  return buffer;
}

/**
 * TTS HTTP Server
 */
const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  
  if (req.method === 'OPTIONS') {
    res.writeHead(200);
    res.end();
    return;
  }
  
  if (req.url === '/tts' && req.method === 'POST') {
    let body = '';
    
    req.on('data', chunk => {
      body += chunk.toString();
    });
    
    req.on('end', async () => {
      try {
        const { text, voice = 'nova', model = 'tts-1', response_format = 'mp3' } = JSON.parse(body);
        
        if (!text) {
          res.writeHead(400);
          res.end(JSON.stringify({ error: 'Text is required' }));
          return;
        }
        
        console.log(`[TTS] Generating: "${text.substring(0, 50)}..."`);
        
        const mp3Response = await openai.audio.speech.create({
          model: model,
          voice: voice,
          input: text,
          response_format: response_format
        });
        
        res.writeHead(200, {
          'Content-Type': response_format === 'mp3' ? 'audio/mpeg' : 'audio/wav',
          'Transfer-Encoding': 'chunked'
        });
        
        const stream = mp3Response.body;
        stream.pipe(res);
        
      } catch (error) {
        console.error('[TTS] Error:', error);
        res.writeHead(500);
        res.end(JSON.stringify({ error: error.message }));
      }
    });
    
  } else if (req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok', service: 'openai-speech-adapter' }));
    
  } else {
    res.writeHead(404);
    res.end('Not Found');
  }
});

server.listen(config.port, () => {
  console.log(`[Adapter] TTS HTTP server on port ${config.port}`);
  console.log(`[Adapter] STT WebSocket server on port ${config.wsPort}`);
  console.log(`[Adapter] OpenAI integration active`);
});

process.on('SIGTERM', () => {
  console.log('[Adapter] Shutting down...');
  wss.close();
  server.close();
  process.exit(0);
});
