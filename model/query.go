package model

const MaxPageSize = 500

// Query 列表筛选和分页参数。
type Query struct {
	Keyword  string
	Tags     []string
	Category string
	Type     string
	FolderID string
	Page     int
	PageSize int
}

func (q *Query) Normalize() {
	q.Page, q.PageSize = normalizePagination(q.Page, q.PageSize)
}

func normalizePagination(page, pageSize int) (int, int) {
	if pageSize < 1 {
		pageSize = 20
	}
	return max(page, 1), min(pageSize, MaxPageSize)
}

func (q *Query) Offset() int {
	return (q.Page - 1) * q.PageSize
}
