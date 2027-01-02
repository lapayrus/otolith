package otolith

import (
	"context"
	"time"

	"go.laravel.com/ai"
)

// AIDriver sends audio to an online provider through Laravel's AI SDK. Keys,
// base URLs and default models come from the SDK's own settings. The SDK
// returns text without word timestamps, and vocabulary does not apply.
type AIDriver struct {
	// Provider is the AI SDK provider name, such as "openai".
	Provider string
}

// Transcribe implements [Driver].
func (d AIDriver) Transcribe(ctx context.Context, req Request) (*Transcript, error) {
	pending := ai.Transcribe(ai.FromPath(req.Path)).Provider(ai.Provider(d.Provider))
	if req.Language != "" {
		pending = pending.Language(req.Language)
	}
	if deadline, ok := ctx.Deadline(); ok {
		pending = pending.Timeout(time.Until(deadline))
	}
	response, err := pending.Run(ctx)
	if err != nil {
		return nil, err
	}
	return &Transcript{Language: req.Language, Text: response.Text}, nil
}
