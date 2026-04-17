import express from 'express';
import { createServer as createViteServer } from 'vite';
import { GoogleGenAI } from '@google/genai';
import dotenv from 'dotenv';
import path from 'path';
import { Readable } from 'stream';

dotenv.config();

// Override global fetch to proxy Gemini API requests
const originalFetch = global.fetch;
global.fetch = async (url, options) => {
  let urlStr = url.toString();
  
  // Intercept requests to the official Gemini API and route them to the proxy
  if (urlStr.includes('generativelanguage.googleapis.com')) {
    urlStr = urlStr.replace('generativelanguage.googleapis.com', 'api.vectorengine.ai');
    urlStr = urlStr.replace(/\/v1alpha\//, '/v1beta/');
    urlStr = urlStr.replace(/\/v1\//, '/v1beta/');
  }
  
  // Apply authentication headers for the proxy
  if (urlStr.includes('api.vectorengine.ai')) {
    const urlObj = new URL(urlStr);
    const headers = new Headers(options?.headers);
    
    let apiKey = urlObj.searchParams.get('key') || headers.get('x-goog-api-key');
    if (!apiKey) {
      apiKey = process.env.USER_API_KEY || process.env.API_KEY || process.env.GEMINI_API_KEY;
    }
    
    urlObj.searchParams.set('key', '');
    
    if (apiKey) {
      headers.set('Authorization', `Bearer ${apiKey}`);
    }
    headers.delete('x-goog-api-key');
    
    return originalFetch(urlObj.toString(), {
      ...options,
      headers
    });
  }
  
  return originalFetch(url, options);
};

const app = express();
app.use(express.json({ limit: '500mb' }));
app.use(express.urlencoded({ limit: '500mb', extended: true }));

const PORT = 3000;

// Initialize Gemini
const getAiClient = () => {
  const apiKey = process.env.USER_API_KEY || process.env.API_KEY || process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('API Key is missing');
  }
  return new GoogleGenAI({ apiKey });
};

async function fetchImageAsBase64(urlOrBase64: string): Promise<string> {
  if (!urlOrBase64) return '';
  if (urlOrBase64.startsWith('blob:')) {
    throw new Error('Cannot fetch blob: URLs on the server: ' + urlOrBase64);
  }
  if (urlOrBase64.startsWith('http')) {
    try {
      let fetchUrl = urlOrBase64;
      if (fetchUrl.includes('generativelanguage.googleapis.com') && !fetchUrl.includes('alt=media')) {
        fetchUrl += (fetchUrl.includes('?') ? '&' : '?') + 'alt=media';
      }
      
      const response = await fetch(fetchUrl);
      if (!response.ok) {
        throw new Error(`Failed to fetch image: ${response.statusText} (${response.status})`);
      }
      const arrayBuffer = await response.arrayBuffer();
      const buffer = Buffer.from(arrayBuffer);
      const contentType = response.headers.get('content-type') || 'image/png';
      return `data:${contentType};base64,${buffer.toString('base64')}`;
    } catch (e: any) {
      throw new Error(`Error fetching image from URL: ${urlOrBase64}. ${e.message}`);
    }
  }
  return urlOrBase64;
}

// API Routes
app.post('/api/generate-text', async (req, res) => {
  try {
    const { prompt, systemInstruction, model = 'gemini-3.1-flash-lite-preview', imagesBase64 = [], texts = [] } = req.body;
    const ai = getAiClient();
    
    const parts: any[] = [];
    
    // Add all incoming images first
    for (const img of imagesBase64) {
      let base64 = typeof img === 'string' ? img : img.base64;
      const name = typeof img === 'string' ? null : img.name;
      
      base64 = await fetchImageAsBase64(base64);
      
      if (base64) {
        if (name) {
          parts.push({ text: `[参考图片: ${name}]` });
        }
        
        let mimeType = 'image/png';
        if (base64.startsWith('data:')) {
          const match = base64.match(/^data:([^;]+);/);
          if (match) {
            mimeType = match[1];
          }
        }
        
        parts.push({
          inlineData: {
            data: base64.split(',')[1] || base64,
            mimeType: mimeType,
          }
        });
      }
    }

    // Add all incoming texts and prompt into a single text part
    let combinedText = '';
    texts.forEach((t: string) => {
      if (t) combinedText += t + '\n\n';
    });

    if (prompt) {
      combinedText += prompt;
    }

    if (combinedText.trim()) {
      parts.push({ text: combinedText.trim() });
    }

    const config: any = {
      temperature: 1,
      topP: 1
    };

    if (systemInstruction) {
      config.systemInstruction = systemInstruction;
    }

    // Use streaming to prevent service worker timeout
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');

    const stream = await ai.models.generateContentStream({
      model,
      contents: { parts },
      config
    });

    for await (const chunk of stream) {
      if (chunk.text) {
        res.write(`data: ${JSON.stringify({ text: chunk.text })}\n\n`);
      }
    }
    res.write('data: [DONE]\n\n');
    res.end();
  } catch (error: any) {
    console.error('Text generation error:', error);
    if (!res.headersSent) {
      res.status(500).json({ error: error.message || String(error) });
    } else {
      res.write(`data: ${JSON.stringify({ error: error.message || String(error) })}\n\n`);
      res.end();
    }
  }
});

app.post('/api/generate-image', async (req, res) => {
  try {
    const { prompt, aspectRatio = 'default', imageSize = '1K', model = 'gemini-3.1-flash-image-preview', imagesBase64 = [], texts = [] } = req.body;
    const ai = getAiClient();

    const parts: any[] = [];
    
    // Add all incoming images
    for (const img of imagesBase64) {
      let base64 = typeof img === 'string' ? img : img.base64;
      const name = typeof img === 'string' ? null : img.name;
      
      base64 = await fetchImageAsBase64(base64);
      
      if (base64) {
        if (name) {
          parts.push({ text: `[参考图片: ${name}]` });
        }
        
        let mimeType = 'image/png';
        if (base64.startsWith('data:')) {
          const match = base64.match(/^data:([^;]+);/);
          if (match) {
            mimeType = match[1];
          }
        }
        
        parts.push({
          inlineData: {
            data: base64.split(',')[1] || base64,
            mimeType: mimeType,
          }
        });
      }
    }

    // Add all incoming texts and prompt into a single text part
    let combinedText = '';
    texts.forEach((t: string) => {
      if (t) combinedText += t + '\n\n';
    });

    if (prompt) {
      combinedText += prompt;
    }

    if (combinedText.trim()) {
      parts.push({ text: combinedText.trim() });
    }

    const config: any = {};
    
    if ((aspectRatio && aspectRatio !== 'default') || (imageSize && imageSize !== 'default')) {
      config.imageConfig = {};
      if (aspectRatio && aspectRatio !== 'default') {
        config.imageConfig.aspectRatio = aspectRatio;
      }
      if (imageSize && imageSize !== 'default') {
        config.imageConfig.imageSize = imageSize;
      }
    }

    // Use SSE to prevent service worker timeout
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');

    // Send a ping every 5 seconds to keep connection alive
    const pingInterval = setInterval(() => {
      res.write('data: {"ping": true}\n\n');
    }, 5000);

    try {
      const response = await ai.models.generateContent({
        model,
        contents: { parts },
        config
      });

      clearInterval(pingInterval);

      let base64Image = null;
      if (response.candidates?.[0]?.content?.parts) {
        for (const part of response.candidates[0].content.parts) {
          if (part.inlineData) {
            base64Image = `data:${part.inlineData.mimeType || 'image/png'};base64,${part.inlineData.data}`;
            break;
          }
        }
      }

      if (!base64Image) {
        throw new Error('No image generated');
      }

      // Chunk the base64 string to avoid SSE line length limits (e.g., 64KB chunks)
      const chunkSize = 64 * 1024;
      for (let i = 0; i < base64Image.length; i += chunkSize) {
        const chunk = base64Image.substring(i, i + chunkSize);
        res.write(`data: ${JSON.stringify({ imageChunk: chunk })}\n\n`);
      }
      
      res.write(`data: ${JSON.stringify({ imageDone: true })}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
    } catch (error: any) {
      clearInterval(pingInterval);
      throw error;
    }
  } catch (error: any) {
    console.error('Image generation error:', error);
    if (!res.headersSent) {
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
    }
    res.write(`data: ${JSON.stringify({ error: error.message || String(error) })}\n\n`);
    res.end();
  }
});

app.post('/api/generate-video', async (req, res) => {
  try {
    const { prompt, aspectRatio = '16:9', model = 'veo-3.1-fast-generate-preview', imageBase64, imagesBase64 = [], duration = 5, resolution = '720p' } = req.body;
    
    // Normalize images to an array
    const allImages = [...imagesBase64];
    if (imageBase64 && !allImages.includes(imageBase64)) {
      allImages.unshift(imageBase64);
    }
    
    if (model.startsWith('doubao-seedance')) {
      const arkApiKey = process.env.ARK_API_KEY;
      if (!arkApiKey) {
        throw new Error('ARK_API_KEY is not configured');
      }

      const content: any[] = [];
      if (prompt) {
        content.push({
          type: 'text',
          text: prompt
        });
      }

      for (const img of allImages) {
        const base64 = await fetchImageAsBase64(img);
        if (base64) {
          content.push({
            type: 'image_url',
            image_url: { url: base64 },
            role: 'reference_image'
          });
        }
      }

      const response = await originalFetch('https://ark.cn-beijing.volces.com/api/v3/contents/generations/tasks', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${arkApiKey}`
        },
        body: JSON.stringify({
          model,
          content,
          generate_audio: false,
          ratio: aspectRatio,
          duration,
          resolution,
          watermark: false
        })
      });

      if (!response.ok) {
        const errText = await response.text();
        throw new Error(`Ark API error: ${response.status} ${errText}`);
      }

      const data = await response.json();
      if (data.error) throw new Error(data.error.message || 'Unknown Ark API error');
      
      const taskId = data.id || data.task_id || data.data?.task_id || data.data?.id;
      if (!taskId) {
        throw new Error('Could not find task ID in response: ' + JSON.stringify(data));
      }
      
      // Return the task ID as operationName
      res.json({ operationName: `ark:${taskId}` });
      return;
    }

    const ai = getAiClient();

    const params: any = {
      model,
      config: {
        numberOfVideos: 1,
        resolution: resolution === '480p' ? '720p' : resolution, // Fallback for Veo
        aspectRatio,
      }
    };

    if (prompt) {
      params.prompt = prompt;
    } else if (model === 'veo-3.1-generate-preview') {
      params.prompt = 'A beautiful video'; // prompt is required for this model
    }

    if (allImages.length > 0) {
      if (model === 'veo-3.1-generate-preview') {
        params.config.referenceImages = [];
        for (const img of allImages) {
          const base64 = await fetchImageAsBase64(img);
          if (base64) {
            params.config.referenceImages.push({
              image: {
                imageBytes: base64.split(',')[1] || base64,
                mimeType: base64.startsWith('data:image/jpeg') ? 'image/jpeg' : 'image/png',
              },
              referenceType: 'ASSET'
            });
          }
        }
        params.config.aspectRatio = '16:9'; // Must be 16:9 for this model with reference images
      } else {
        // veo-3.1-fast-generate-preview uses single image
        const base64 = await fetchImageAsBase64(allImages[0]);
        if (base64) {
          params.image = {
            imageBytes: base64.split(',')[1] || base64,
            mimeType: base64.startsWith('data:image/jpeg') ? 'image/jpeg' : 'image/png',
          };
        }
      }
    }

    let operation = await ai.models.generateVideos(params);

    // For a real app, we should return the operation ID and let the client poll.
    // But for this prototype, we'll wait a bit or just return a mock if it takes too long.
    // Actually, waiting here might timeout the HTTP request. We should poll.
    // Let's just return the operation name so the client can poll.
    res.json({ operationName: operation.name });
  } catch (error: any) {
    console.error('Video generation error:', error);
    res.status(500).json({ error: error.message || String(error) });
  }
});

app.get('/api/poll-video', async (req, res) => {
  try {
    const { operationName } = req.query;
    
    if (typeof operationName === 'string' && operationName.startsWith('ark:')) {
      const taskId = operationName.replace('ark:', '');
      const arkApiKey = process.env.ARK_API_KEY;
      
      const response = await originalFetch(`https://ark.cn-beijing.volces.com/api/v3/contents/generations/tasks/${taskId}`, {
        method: 'GET',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${arkApiKey}`
        }
      });

      if (!response.ok) {
        const errText = await response.text();
        throw new Error(`Ark API error: ${response.status} ${errText}`);
      }

      const data = await response.json();
      if (data.error) throw new Error(data.error.message || 'Unknown Ark API error');

      const taskData = data.data || data;
      console.log(`[Ark API Poll] Task ${taskId} status:`, taskData.status, taskData);

      if (taskData.status === 'succeed' || taskData.status === 'SUCCEEDED' || taskData.status === 'succeeded') {
        const videoUrl = taskData.content?.video_url;
        const downloadLink = typeof videoUrl === 'string' ? videoUrl : videoUrl?.url;
        res.json({ done: true, uri: downloadLink, status: taskData.status });
      } else if (taskData.status === 'failed' || taskData.status === 'FAILED') {
        throw new Error(taskData.error?.message || 'Video generation failed');
      } else {
        res.json({ done: false, status: taskData.status });
      }
      return;
    }

    const ai = getAiClient();
    
    // We need to reconstruct the operation object to poll
    const operation = await ai.operations.getVideosOperation({ operation: { name: operationName as string } as any });
    
    if (operation.done) {
      const downloadLink = operation.response?.generatedVideos?.[0]?.video?.uri;
      res.json({ done: true, uri: downloadLink });
    } else {
      res.json({ done: false });
    }
  } catch (error: any) {
    console.error('Video polling error:', error);
    res.status(500).json({ error: error.message || String(error) });
  }
});

app.post('/api/agent-generate', async (req, res) => {
  try {
    const { prompt, currentCanvas, model = 'gemini-3.1-pro-preview', globalSettings } = req.body;
    const ai = getAiClient();
    
    const systemInstruction = `
You are an expert workflow designer and optimizer for a node-based canvas application.
The user will provide a requirement, and you must generate a JSON structure representing the nodes and edges to fulfill that requirement.

CRITICAL RULES:
1. DO NOT CREATE AGENT NODES. An Agent node cannot create another Agent node. If you output an 'agentNode', it will break the system. Only output 'aiTextGen', 'aiImageGen', 'aiVideoGen', 'textDisplay', 'imageDisplay', 'videoDisplay'.
2. When creating 'aiTextGen' nodes, the 'prompt' field MUST be clean, well-formatted, and explicitly specify the exact output format required by downstream nodes. Do not output conversational text in the prompt field. If the 'aiTextGen' node is meant to generate a prompt for an 'aiImageGen' or 'aiVideoGen' node, instruct it to output ONLY the prompt text, without any conversational filler like "Here is the prompt:" or markdown formatting.
3. Think deeply about the user's goal. If optimizing existing nodes, address recurring issues and ensure the workflow is logical and complete.
4. Use the provided global model parameters if applicable.
5. If you are optimizing or modifying existing nodes provided in the Current Canvas State, you MUST KEEP their original "id" values. Do not generate new IDs for existing nodes.

Global Settings:
${globalSettings ? JSON.stringify(globalSettings, null, 2) : 'None provided'}

Available Node Types:
- textDisplay: Displays static text. Data: { text: string }
- imageDisplay: Displays an image. Data: { imageName: string }
- videoDisplay: Displays a video. Data: { videoName: string }
- aiTextGen: Generates text using AI. Data: { prompt: string, systemInstruction: string, model: string }
- aiImageGen: Generates an image using AI. Data: { prompt: string, aspectRatio: "16:9" | "1:1" | "9:16" | "4:3" | "global", imageSize: "1K" | "2K" | "4K" | "512px" | "global", isIndependent: boolean, model: string }
- aiVideoGen: Generates a video using AI. Data: { prompt: string, numberOfVideos: number, model: string }

Current Canvas State (for context, do NOT recreate these nodes unless requested):
${JSON.stringify(currentCanvas, null, 2)}

JSON Schema to return:
{
  "runMode": "sequential" | "parallel",
  "nodes": [
    {
      "id": "unique-string-id",
      "type": "node-type",
      "position": { "x": number, "y": number },
      "data": { ...node-specific-data }
    }
  ],
  "edges": [
    {
      "source": "source-node-id",
      "target": "target-node-id",
      "sourceHandle": "optional-source-handle-id",
      "targetHandle": "optional-target-handle-id"
    }
  ]
}

Positioning:
- Arrange nodes logically from left to right or top to bottom.
- Spacing should be around 350px horizontally and 200px vertically.
- Start at x: 0, y: 0.

Edges:
- Connect nodes that depend on each other. For example, an aiTextGen node generating an image prompt should connect to an aiImageGen node.

Run Mode:
- Set "runMode" to "sequential" if nodes depend on each other's output, or "parallel" if they can run independently.
- For aiImageGen nodes, set "isIndependent": true if it should run independently without waiting for previous text nodes, otherwise false.
- Do NOT change the size and aspect ratio of AI generators unless explicitly requested by the user.

Return ONLY valid JSON.
`;

    // Use SSE to prevent service worker timeout
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');

    // Send a ping every 5 seconds to keep connection alive
    const pingInterval = setInterval(() => {
      res.write('data: {"ping": true}\n\n');
    }, 5000);

    try {
      const response = await ai.models.generateContent({
        model: model,
        contents: prompt,
        config: {
          systemInstruction,
          responseMimeType: 'application/json',
        }
      });

      clearInterval(pingInterval);

      let responseText = response.text || '{}';
      // Strip markdown formatting if present
      if (responseText.startsWith('```json')) {
        responseText = responseText.replace(/^```json\n?/, '').replace(/\n?```$/, '');
      } else if (responseText.startsWith('```')) {
        responseText = responseText.replace(/^```\n?/, '').replace(/\n?```$/, '');
      }

      res.write(`data: ${JSON.stringify(JSON.parse(responseText))}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
    } catch (error: any) {
      clearInterval(pingInterval);
      throw error;
    }
  } catch (error: any) {
    console.error('Agent generation error:', error);
    if (!res.headersSent) {
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
    }
    res.write(`data: ${JSON.stringify({ error: error.message || String(error) })}\n\n`);
    res.end();
  }
});

app.get('/api/proxy-image', async (req, res) => {
  try {
    const { url } = req.query;
    if (!url || typeof url !== 'string') {
      return res.status(400).json({ error: 'Missing or invalid URL' });
    }

    if (url.startsWith('blob:')) {
      return res.status(400).json({ error: 'Cannot proxy blob: URLs. These are local to the browser.' });
    }

    console.log('Proxying image URL:', url);
    const headers: any = {};
    if (url.includes('generativelanguage.googleapis.com') || url.includes('vectorengine.ai')) {
      headers['x-goog-api-key'] = process.env.USER_API_KEY || process.env.API_KEY || process.env.GEMINI_API_KEY || '';
    }

    let fetchUrl = url;
    if (fetchUrl.includes('generativelanguage.googleapis.com') && !fetchUrl.includes('alt=media')) {
      fetchUrl += (fetchUrl.includes('?') ? '&' : '?') + 'alt=media';
    }

    const response = await fetch(fetchUrl, {
      method: 'GET',
      headers: {
        ...headers,
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept': '*/*'
      },
    });

    if (!response.ok) {
      console.error(`Failed to fetch image: ${response.status} ${response.statusText}`);
      const text = await response.text();
      console.error('Response body:', text);
      throw new Error(`Failed to fetch image: ${response.statusText}`);
    }

    const contentType = response.headers.get('content-type') || 'image/jpeg';
    res.setHeader('Content-Type', contentType);
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    
    const arrayBuffer = await response.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    res.send(buffer);
  } catch (error: any) {
    console.error('Image proxy error:', error);
    res.status(500).json({ error: error.message || String(error) });
  }
});

app.get('/api/video-proxy', async (req, res) => {
  try {
    let url = req.query.url as string;
    const b64url = req.query.b64url as string;
    
    if (b64url) {
      url = Buffer.from(b64url, 'base64').toString('utf-8');
    }

    if (!url || typeof url !== 'string') {
      return res.status(400).json({ error: 'Missing or invalid URL' });
    }

    if (url.startsWith('blob:')) {
      return res.status(400).json({ error: 'Cannot proxy blob: URLs. These are local to the browser.' });
    }

    const headers: any = {};
    if (url.includes('generativelanguage.googleapis.com') || url.includes('vectorengine.ai')) {
      headers['x-goog-api-key'] = process.env.USER_API_KEY || process.env.API_KEY || process.env.GEMINI_API_KEY || '';
    }

    let fetchUrl = url;
    if (fetchUrl.includes('generativelanguage.googleapis.com') && !fetchUrl.includes('alt=media')) {
      fetchUrl += (fetchUrl.includes('?') ? '&' : '?') + 'alt=media';
    }

    const response = await fetch(fetchUrl, {
      method: 'GET',
      headers: {
        ...headers,
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept': '*/*'
      },
      redirect: 'follow'
    });

    if (!response.ok) {
      const text = await response.text().catch(() => '');
      console.error(`Video proxy failed for URL ${url}: ${response.status} ${response.statusText} - ${text}`);
      throw new Error(`Failed to fetch video: ${response.statusText}`);
    }

    res.setHeader('Content-Type', response.headers.get('content-type') || 'video/mp4');
    
    // Stream the response body directly to the client
    if (response.body) {
      // @ts-ignore
      Readable.fromWeb(response.body).pipe(res);
    } else {
      const arrayBuffer = await response.arrayBuffer();
      const buffer = Buffer.from(arrayBuffer);
      res.send(buffer);
    }
  } catch (error: any) {
    console.error('Video proxy error:', error);
    res.status(500).json({ error: error.message || String(error) });
  }
});

async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
  
  // Increase timeout to 5 minutes for long AI generation requests
  server.setTimeout(300000);
}

startServer();
