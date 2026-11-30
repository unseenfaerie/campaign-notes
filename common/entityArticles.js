function validateArticles(value) {
    if (!Array.isArray(value)) throw new Error('Invalid articles: expected an array');
    const ids = new Set();
    return value.map((article) => {
        if (!article || typeof article !== 'object' || Array.isArray(article) ||
            Object.keys(article).some((key) => !['id', 'title', 'body'].includes(key)) ||
            typeof article.id !== 'string' || !article.id.trim() ||
            typeof article.title !== 'string' || !article.title.trim() ||
            typeof article.body !== 'string' || !article.body.trim()) {
            throw new Error('Invalid article: id, title and body are required');
        }
        if (ids.has(article.id)) throw new Error('Invalid articles: duplicate ID');
        ids.add(article.id);
        return { id: article.id, title: article.title, body: article.body };
    });
}

module.exports = { validateArticles };
