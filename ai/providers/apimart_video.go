package providers

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"

	"github.com/basketikun/infinite-canvas/ai"
)

const apimartVideoBaseURL = "https://api.apimart.ai/v1"

type apimartVideoProvider struct {
	apimartVideoDefinition
	apiKey string
	client *http.Client
}

func init() {
	for _, definition := range []apimartVideoDefinition{apimartMini, apimartSeedance25, apimartMagi2, apimartHappyWan} {
		ai.MustRegister(ai.ProviderType{
			ID: definition.id, Name: definition.name,
			Capabilities: []ai.Capability{ai.CapabilityVideoGenerate}, VideoRequestSchema: definition.schema,
			ConfigFields: []ai.ConfigField{{Key: "apiKey", Label: "API Key", Type: "password", Required: true}},
			New: func(raw json.RawMessage) (ai.Provider, error) {
				var config struct {
					APIKey string `json:"apiKey"`
				}
				if err := json.Unmarshal(raw, &config); err != nil {
					return nil, fmt.Errorf("APIMart 视频供应商配置无效")
				}
				key := strings.TrimSpace(config.APIKey)
				if key == "" {
					return nil, fmt.Errorf("请填写 APIMart API Key")
				}
				return &apimartVideoProvider{apiKey: key, client: newVideoHTTPClient(), apimartVideoDefinition: definition}, nil
			},
		})
	}
}

func (p *apimartVideoProvider) CreateVideo(ctx context.Context, request ai.VideoRequest) (ai.VideoTask, error) {
	body, err := p.requestBody(request)
	if err != nil {
		return ai.VideoTask{}, err
	}
	return p.submitVideo(ctx, body, request.Prompt)
}

func (p *apimartVideoProvider) submitVideo(ctx context.Context, body []byte, prompt string) (ai.VideoTask, error) {
	wire, response, err := p.request(ctx, http.MethodPost, "/videos/generations", body, prompt)
	if err != nil {
		return ai.VideoTask{}, err
	}
	var receipt []struct {
		TaskID string `json:"task_id"`
	}
	if json.Unmarshal(wire.Data, &receipt) != nil || len(receipt) != 1 || !videoRequestID.MatchString(receipt[0].TaskID) {
		return ai.VideoTask{}, &ai.VideoSubmissionError{
			Message: "APIMart 返回无效任务回执", Uncertain: true, Stage: "decode_response", Response: response,
		}
	}
	return ai.VideoTask{ID: receipt[0].TaskID, SubmissionResponse: response}, nil
}

func (p *apimartVideoProvider) GetVideo(ctx context.Context, id string) (ai.VideoTask, error) {
	if !videoRequestID.MatchString(id) {
		return ai.VideoTask{}, &ai.TaskQueryError{Kind: ai.TaskIssueUnknown, Message: "APIMart 任务 ID 无效"}
	}
	wire, _, err := p.request(ctx, http.MethodGet, "/tasks/"+url.PathEscape(id)+"?language=zh", nil, "")
	if err != nil {
		return ai.VideoTask{}, err
	}
	var remote struct {
		ID       string      `json:"id"`
		Status   string      `json:"status"`
		Progress int         `json:"progress"`
		Cost     json.Number `json:"cost"`
		Error    struct {
			Message string `json:"message"`
		} `json:"error"`
		Result struct {
			Videos []struct {
				URLs []string `json:"url"`
			} `json:"videos"`
		} `json:"result"`
	}
	if err := json.Unmarshal(wire.Data, &remote); err != nil {
		return ai.VideoTask{}, ai.NewTaskQueryError(0, "APIMart 任务响应格式无效")
	}
	if remote.ID != id {
		return ai.VideoTask{}, &ai.TaskQueryError{Kind: ai.TaskIssueUnknown, Message: "APIMart 返回不匹配的任务 ID，请确认原任务"}
	}
	task := ai.VideoTask{ID: id, Status: remote.Status, Progress: max(0, min(remote.Progress, 100))}
	switch remote.Status {
	case "submitted", "pending":
		task.Status = "pending"
	case "processing":
	case "failed", "cancelled":
		task.Error = apimartErrorMessage(remote.Error.Message, "APIMart 视频生成失败", p.apiKey)
	case "completed":
		if len(remote.Result.Videos) == 0 {
			return ai.VideoTask{}, ai.NewTaskQueryError(0, "APIMart 暂未返回视频结果")
		}
		for _, video := range remote.Result.Videos {
			if len(video.URLs) == 0 {
				return ai.VideoTask{}, ai.NewTaskQueryError(0, "APIMart 暂未返回视频结果")
			}
			u, err := url.Parse(video.URLs[0])
			if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil {
				return ai.VideoTask{}, ai.NewTaskQueryError(0, "APIMart 返回无效视频地址")
			}
			task.ResultURLs = append(task.ResultURLs, video.URLs[0])
		}
		if remote.Cost != "" {
			task.Cost, task.Currency = remote.Cost.String(), "USD"
		}
	default:
		return ai.VideoTask{}, &ai.TaskQueryError{Kind: ai.TaskIssueUnknown, Message: "APIMart 返回未知任务状态，请确认原任务"}
	}
	return task, nil
}

type apimartVideoEnvelope struct {
	Code  int             `json:"code"`
	Data  json.RawMessage `json:"data"`
	Error struct {
		Message string `json:"message"`
	} `json:"error"`
}

func (p *apimartVideoProvider) request(ctx context.Context, method, path string, body []byte, prompt string) (apimartVideoEnvelope, ai.VideoSubmissionResponse, error) {
	var response ai.VideoSubmissionResponse
	create := method == http.MethodPost
	fail := func(message, stage string, status int, uncertain bool) (apimartVideoEnvelope, ai.VideoSubmissionResponse, error) {
		if create {
			return apimartVideoEnvelope{}, response, &ai.VideoSubmissionError{Message: message, Stage: stage, Response: response, Uncertain: uncertain}
		}
		return apimartVideoEnvelope{}, response, ai.NewTaskQueryError(status, message)
	}
	req, err := http.NewRequestWithContext(ctx, method, apimartVideoBaseURL+path, bytes.NewReader(body))
	if err != nil {
		return fail("无法创建 APIMart 请求", "prepare", 0, false)
	}
	req.Header.Set("Authorization", "Bearer "+p.apiKey)
	var trace *videoSubmissionTrace
	if create {
		req.Header.Set("Content-Type", "application/json")
		req, trace = traceVideoSubmission(req)
	}
	resp, err := p.client.Do(req)
	if err != nil {
		if stage := trace.retryStage(err); stage != "" {
			return apimartVideoEnvelope{}, response, &ai.VideoSubmissionError{Message: "未能连接 APIMart", Stage: stage, RetryableBeforeSend: true}
		}
		return fail("APIMart 请求失败", "send_or_receive", 0, true)
	}
	defer resp.Body.Close()
	response = videoSubmissionResponse(resp, p.apiKey, "X-APIMart-Request-ID")
	const limit = 1 << 20
	data, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if err != nil || len(data) > limit {
		return fail("APIMart 响应读取失败", "read_response", resp.StatusCode, true)
	}
	var wire apimartVideoEnvelope
	decodeErr := json.Unmarshal(data, &wire)
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		fallback := fmt.Sprintf("APIMart 返回 HTTP %d", resp.StatusCode)
		message := apimartErrorMessage(wire.Error.Message, fallback, p.apiKey, prompt)
		rejected := false
		switch resp.StatusCode {
		case http.StatusBadRequest, http.StatusUnauthorized, http.StatusPaymentRequired, http.StatusForbidden, http.StatusUnprocessableEntity:
			rejected = decodeErr == nil && strings.TrimSpace(wire.Error.Message) != "" &&
				(len(wire.Data) == 0 || string(wire.Data) == "null" || string(wire.Data) == "[]")
		}
		return fail(message, "http_response", resp.StatusCode, !rejected)
	}
	if decodeErr != nil || wire.Code != http.StatusOK {
		return fail("APIMart 响应格式无效", "decode_response", 0, true)
	}
	return wire, response, nil
}

func apimartErrorMessage(message, fallback string, secrets ...string) string {
	if strings.TrimSpace(message) == "" {
		return fallback
	}
	return safeProviderReason(message, fallback, secrets...)
}

var _ ai.VideoGenerator = (*apimartVideoProvider)(nil)
