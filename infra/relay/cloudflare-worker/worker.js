const DEFAULT_MODEL = "gemini-3-pro-image-preview";

const MODE_PROMPTS = {
  colorize_only:
    "Colorize this old photo naturally while preserving original identity, facial features, lighting, and composition. Avoid changing age, expression, clothing, background layout, or adding new objects.",
  restore_only:
    "Restore this old photo by improving sharpness and removing blur/noise while preserving original identity, facial features, composition, and scene authenticity. Do not over-smooth skin.",
  scratch_only:
    "Repair scratches, creases, and dust artifacts in this old photo while preserving all original details, identity, and composition. Keep realistic texture and avoid adding new elements.",
  restore_color_scratch:
    "Fully restore this old photo: remove scratches/noise, improve clarity, and colorize naturally. Preserve the person identity, face geometry, clothing, and background composition with realistic details.",
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/health") {
      return jsonResponse(200, { ok: true });
    }

    if (request.method !== "POST" || url.pathname !== "/v1/restore") {
      return jsonResponse(404, {
        error: "not_found",
        message: "Use POST /v1/restore",
      });
    }

    const expectedSecret = env.RELAY_SECRET ? String(env.RELAY_SECRET) : "";
    if (expectedSecret) {
      const relaySecret = request.headers.get("x-relay-secret");
      if (!relaySecret || relaySecret !== expectedSecret) {
        return jsonResponse(401, {
          error: "unauthorized",
          message: "Invalid relay secret",
        });
      }
    }

    let body;
    try {
      body = await request.json();
    } catch {
      return jsonResponse(400, {
        error: "invalid_json",
        message: "Request body must be JSON",
      });
    }

    const imageBase64 =
      typeof body?.imageBase64 === "string" ? body.imageBase64.trim() : "";
    const mode = typeof body?.mode === "string" ? body.mode : "restore_color_scratch";
    const mimeType =
      typeof body?.mimeType === "string" && body.mimeType.trim()
        ? body.mimeType.trim()
        : "image/jpeg";
    const model =
      typeof body?.model === "string" && body.model.trim()
        ? body.model.trim()
        : env.GOOGLE_GENAI_MODEL || DEFAULT_MODEL;

    if (!imageBase64) {
      return jsonResponse(400, {
        error: "invalid_request",
        message: "imageBase64 is required",
      });
    }

    const apiKey = env.GOOGLE_GENAI_API_KEY ? String(env.GOOGLE_GENAI_API_KEY) : "";
    if (!apiKey) {
      return jsonResponse(500, {
        error: "missing_api_key",
        message: "GOOGLE_GENAI_API_KEY is not configured",
      });
    }

    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      model,
    )}:generateContent?key=${encodeURIComponent(apiKey)}`;

    const prompt = MODE_PROMPTS[mode] || MODE_PROMPTS.restore_color_scratch;
    const googleResponse = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        contents: [
          {
            parts: [
              { text: prompt },
              {
                inline_data: {
                  mime_type: mimeType,
                  data: imageBase64,
                },
              },
            ],
          },
        ],
        generationConfig: {
          responseModalities: ["IMAGE", "TEXT"],
        },
      }),
    });

    if (!googleResponse.ok) {
      const text = await googleResponse.text();
      return jsonResponse(502, {
        error: "google_genai_failed",
        status: googleResponse.status,
        message: text.slice(0, 500),
      });
    }

    const payload = await googleResponse.json();
    const imagePart = findFirstImagePart(payload);
    if (!imagePart?.data) {
      return jsonResponse(502, {
        error: "no_image_output",
        message: findFirstTextPart(payload) || "Google response has no image output",
      });
    }

    return jsonResponse(200, {
      provider: `google-relay:${model}`,
      providerJobId: payload?.responseId || payload?.modelVersion,
      outputBase64: imagePart.data,
      outputMimeType: imagePart.mimeType || "image/jpeg",
    });
  },
};

function jsonResponse(status, data) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

function findFirstImagePart(payload) {
  if (!Array.isArray(payload?.candidates)) {
    return null;
  }

  for (const candidate of payload.candidates) {
    const parts = candidate?.content?.parts;
    if (!Array.isArray(parts)) {
      continue;
    }

    for (const part of parts) {
      const inline = part?.inlineData || part?.inline_data;
      if (inline?.data) {
        return {
          data: inline.data,
          mimeType: inline.mimeType || inline.mime_type,
        };
      }
    }
  }

  return null;
}

function findFirstTextPart(payload) {
  if (!Array.isArray(payload?.candidates)) {
    return null;
  }

  for (const candidate of payload.candidates) {
    const parts = candidate?.content?.parts;
    if (!Array.isArray(parts)) {
      continue;
    }

    for (const part of parts) {
      if (typeof part?.text === "string" && part.text.trim()) {
        return part.text.trim();
      }
    }
  }

  return null;
}
