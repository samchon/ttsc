import Link from "next/link";

// The front matter names a day in UTC, wherever the site is built.
function formatDate(date) {
  return new Date(date).toLocaleDateString("en-US", { timeZone: "UTC" });
}

export default function BlogPostCard({ post }) {
  const { frontMatter } = post;
  const tags = frontMatter.tags ?? [];

  return (
    <Link href={post.route} className="ttsc-blog-card">
      <img
        src={frontMatter.ogImage ?? "/og.jpg"}
        alt={frontMatter.title ?? "Blog cover image"}
        className="ttsc-blog-card-image"
      />
      <div className="ttsc-blog-card-body">
        <h2 className="ttsc-blog-card-title">{frontMatter.title}</h2>
        {frontMatter.description ? (
          <p className="ttsc-blog-card-description">
            {frontMatter.description}
          </p>
        ) : null}
        {tags.length ? (
          <div className="ttsc-blog-card-tags">
            {tags.slice(0, 4).map((tag) => (
              <span key={tag}>#{tag}</span>
            ))}
          </div>
        ) : null}
        <div className="ttsc-blog-card-meta">
          <span>{formatDate(frontMatter.date)}</span>
          {frontMatter.author ? <span>{frontMatter.author}</span> : null}
        </div>
      </div>
    </Link>
  );
}
