package canvasdocument

import "encoding/json"

// DecodeNodes reads a caller's projection without rewriting the saved document.
// A null document has no projection. Callers that protect media treat it as an error.
func DecodeNodes[Node any](data []byte) (nodes []Node, documentExists bool, err error) {
	var document *struct {
		Nodes []Node `json:"nodes"`
	}
	if err := json.Unmarshal(data, &document); err != nil {
		return nil, false, err
	}
	if document == nil {
		return nil, false, nil
	}
	return document.Nodes, true, nil
}
