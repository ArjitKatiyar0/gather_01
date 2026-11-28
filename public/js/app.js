import { api, ApiError } from "./api.js";

const feedList = document.querySelector("#feed-list");
const storyList = document.querySelector("#stories-list");
const searchInput = document.querySelector("#search");
const composeInput = document.querySelector("#post-input");
const publishButton = document.querySelector("#publish-button");
const pauseButton = document.querySelector("#pause-button");
const liveIndicator = document.querySelector("#live-indicator");
const liveMessage = document.querySelector("#live-message");
const toast = document.querySelector("#toast");
const storyDialog = document.querySelector("#story-dialog");
const authDialog = document.querySelector("#auth-dialog");
const authForm = document.querySelector("#auth-form");
const authError = document.querySelector("#auth-error");
const authSubmit = document.querySelector("#auth-submit");
const authNameField = document.querySelector("#name-field");
const authNameInput = authNameField.querySelector("input");
const authPasswordInput = authForm.elements.password;
const postMediaInput = document.querySelector("#post-media");
const postMediaPreview = document.querySelector("#post-media-preview");
const storyMediaInput = document.querySelector("#story-media-input");
const storyMediaPreview = document.querySelector("#story-media-preview");
const storyForm = document.querySelector("#story-compose-form");
const avatarUploadInput = document.querySelector("#avatar-upload-input");
const avatarUploadPreview = document.querySelector("#avatar-upload-preview");
const featureDemo = document.querySelector(".feature-demo");
const maxMediaBytes = 20 * 1024 * 1024;
const maxAvatarBytes = 5 * 1024 * 1024;
const allowedAvatarTypes = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);
const mediaExtensions = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/gif": "gif",
  "image/webp": "webp",
  "video/mp4": "mp4",
  "video/webm": "webm"
};

const state = {
  user: null,
  posts: [],
  stories: [],
  filter: "for-you",
  activeView: "home",
  profilePosts: [],
  communities: [],
  publicProfile: null,
  publicProfileRequest: 0,
  viewedProfileId: null,
  communitiesLoaded: false,
  pendingPostActions: new Set(),
  pendingView: null,
  profileTab: "posts",
  settingsTab: "profile",
  search: "",
  paused: false,
  authMode: "login",
  demoAccountAvailable: false,
  blobUploadsEnabled: false,
  story: null,
  loading: false,
  featureDemo: {
    liked: false,
    likes: 12,
    saved: false,
    updates: 0,
    appUpdates: 0,
    lastAppUpdate: ""
  }
};

let toastTimer;
let refreshTimer;
let liveRefreshTimer;
const previewUrls = new WeakMap();

function initials(name) {
  return name.trim().split(/\s+/).slice(0, 2).map(part => part[0]).join("").toUpperCase();
}

function updateMediaPreview(input, preview, includeRemoveButton = false) {
  const previousUrl = previewUrls.get(input);
  if (previousUrl) URL.revokeObjectURL(previousUrl);
  preview.replaceChildren();
  const file = input.files?.[0];
  if (includeRemoveButton) {
    document.querySelector("#remove-post-media").hidden = !file;
  }
  if (!file) {
    preview.hidden = true;
    return;
  }
  if (file.size > maxMediaBytes) {
    input.value = "";
    if (includeRemoveButton) document.querySelector("#remove-post-media").hidden = true;
    preview.hidden = true;
    showToast("Media files must be 20 MB or smaller.");
    return;
  }

  const url = URL.createObjectURL(file);
  previewUrls.set(input, url);
  const media = document.createElement(file.type.startsWith("video/") ? "video" : "img");
  media.src = url;
  media.controls = file.type.startsWith("video/");
  media.muted = file.type.startsWith("video/");
  media.playsInline = true;
  media.alt = file.type.startsWith("image/") ? file.name : "";
  const name = document.createElement("div");
  name.className = "media-preview-name";
  name.textContent = `${file.name} · ${(file.size / (1024 * 1024)).toFixed(1)} MB`;
  preview.append(media, name);

  preview.hidden = false;
}

function updateAvatarPreview() {
  const previousUrl = previewUrls.get(avatarUploadInput);
  if (previousUrl) URL.revokeObjectURL(previousUrl);
  const file = avatarUploadInput.files?.[0];
  if (!file) {
    setAvatarContent(avatarUploadPreview, state.user || { initials: "G", color: "#8f78d6" });
    return;
  }
  const message = document.querySelector("#avatar-settings-message");
  if (!allowedAvatarTypes.has(file.type) || file.size > maxAvatarBytes) {
    avatarUploadInput.value = "";
    setAvatarContent(avatarUploadPreview, state.user || { initials: "G", color: "#8f78d6" });
    message.textContent = file.size > maxAvatarBytes
      ? "Profile pictures must be 5 MB or smaller."
      : "Choose a JPEG, PNG, GIF, or WebP image.";
    message.classList.add("error");
    message.hidden = false;
    return;
  }
  message.hidden = true;
  message.classList.remove("error");
  const url = URL.createObjectURL(file);
  previewUrls.set(avatarUploadInput, url);
  setAvatarContent(avatarUploadPreview, { ...state.user, avatarUrl: url });
}

function mediaFormData(text, file) {
  const formData = new FormData();
  if (text.trim()) formData.set("text", text.trim());
  if (file) formData.set("media", file, file.name);
  return formData;
}

async function uploadMedia(file, purpose) {
  if (!file || !state.blobUploadsEnabled) return null;
  const extension = mediaExtensions[file.type];
  if (!extension) {
    throw new ApiError(415, "UNSUPPORTED_MEDIA_TYPE", "Choose a supported image or video file.");
  }
  const { upload } = await import("./blob-upload.bundle.js");
  const blob = await upload(`uploads/${crypto.randomUUID()}.${extension}`, file, {
    access: "public",
    handleUploadUrl: "/api/media/upload",
    contentType: file.type,
    clientPayload: JSON.stringify({ purpose })
  });
  return { url: blob.url, type: file.type };
}

function setAvatarContent(avatar, person) {
  avatar.style.setProperty("--avatar-color", person.color || "#8f78d6");
  if (person.avatarUrl) {
    const image = document.createElement("img");
    image.src = person.avatarUrl;
    image.alt = "";
    image.addEventListener("error", () => {
      if (image.parentElement === avatar) {
        avatar.textContent = person.initials || initials(person.name || "G");
      }
    }, { once: true });
    avatar.replaceChildren(image);
  } else {
    avatar.textContent = person.initials || initials(person.name || "G");
  }
}

function makeAvatar(person, size = "") {
  const avatar = document.createElement("span");
  avatar.className = `avatar${size ? ` ${size}` : ""}`;
  setAvatarContent(avatar, person);
  avatar.setAttribute("aria-hidden", "true");
  return avatar;
}

function updateAvatarReferences(user) {
  const updatePerson = person => person?.id === user.id
    ? { ...person, name: user.name, initials: user.initials, color: user.color, avatarUrl: user.avatarUrl }
    : person;
  const updatePost = post => ({
    ...post,
    author: updatePerson(post.author),
    comments: post.comments.map(comment => comment.userId === user.id
      ? { ...comment, name: user.name, color: user.color, avatarUrl: user.avatarUrl }
      : comment)
  });

  state.posts = state.posts.map(updatePost);
  state.profilePosts = state.profilePosts.map(updatePost);
  state.stories = state.stories.map(story => ({ ...story, user: updatePerson(story.user) }));
  state.communities = state.communities.map(updatePerson);
  if (state.publicProfile) {
    state.publicProfile = {
      ...state.publicProfile,
      user: updatePerson(state.publicProfile.user),
      posts: state.publicProfile.posts.map(updatePost)
    };
  }
  if (state.story?.user) state.story = { ...state.story, user: updatePerson(state.story.user) };

  setAvatarContent(document.querySelector("#profile-avatar"), user);
  renderHeader();
  renderComposer();
  renderStories();
  renderFeed();
  renderProfilePosts();
  if (state.communitiesLoaded) renderCommunities(state.communities);
  if (state.publicProfile) renderPublicProfile();
  if (state.story?.user?.id === user.id) setAvatarContent(document.querySelector("#story-avatar"), user);
}

function makeProfileAvatarButton(person) {
  if (!person.id) return makeAvatar(person);
  const button = document.createElement("button");
  button.className = "profile-avatar-trigger";
  button.type = "button";
  button.dataset.profileUserId = person.id;
  button.setAttribute("aria-label", `View ${person.name}'s profile`);
  button.append(makeAvatar(person));
  return button;
}

function showToast(message) {
  window.clearTimeout(toastTimer);
  toast.textContent = message;
  toast.classList.add("show");
  toastTimer = window.setTimeout(() => toast.classList.remove("show"), 2800);
}

function openAuth(mode = "login") {
  setAuthMode(mode);
  if (!authDialog.open) authDialog.showModal();
}

function setAuthMode(mode) {
  state.authMode = mode;
  const registering = mode === "register";
  document.querySelector("#auth-title").textContent = registering ? "Make yourself at home." : "A little more connected.";
  document.querySelector("#auth-copy").textContent = registering
    ? "Create an account to share moments with your circle."
    : "Sign in to share moments with your circle.";
  document.querySelector("#auth-switch-label").textContent = registering ? "Already have an account?" : "New around here?";
  document.querySelector("#auth-switch").textContent = registering ? "Sign in" : "Create an account";
  document.querySelector("#demo-credentials").hidden = registering || !state.demoAccountAvailable;
  authNameField.hidden = !registering;
  authNameInput.required = registering;
  authPasswordInput.autocomplete = registering ? "new-password" : "current-password";
  authSubmit.textContent = registering ? "Create account" : "Sign in";
  authError.hidden = true;
  authError.textContent = "";
}

function renderHeader() {
  const topActions = document.querySelector(".top-actions");
  const toggle = document.querySelector("#profile-menu-toggle");
  const avatar = document.querySelector("#header-avatar");
  const name = document.querySelector("#header-name");
  const menu = document.querySelector("#profile-menu");
  setAvatarContent(avatar, state.user || { initials: "G", color: "#8f78d6" });
  name.textContent = state.user?.name ?? "Account";
  toggle.setAttribute("aria-label", state.user ? `Account menu for ${state.user.name}` : "Sign in or create an account");
  menu.replaceChildren();
  if (state.user) {
    menu.append(
      accountMenuLink("My profile", "profile"),
      accountMenuLink("Communities", "communities"),
      accountMenuLink("Saved posts", "saved")
    );
    const settings = document.createElement("button");
    settings.className = "profile-menu-item";
    settings.type = "button";
    settings.setAttribute("role", "menuitem");
    settings.dataset.accountSettings = "true";
    settings.textContent = "Settings";
    menu.append(settings);
    const divider = document.createElement("div");
    divider.className = "profile-menu-divider";
    menu.append(divider);
    const signOut = document.createElement("button");
    signOut.className = "profile-menu-item";
    signOut.type = "button";
    signOut.setAttribute("role", "menuitem");
    signOut.dataset.accountSignout = "true";
    signOut.textContent = "Sign out";
    menu.append(signOut);
  } else {
    for (const [label, mode] of [["Sign in", "login"], ["Create an account", "register"]]) {
      const item = document.createElement("button");
      item.className = "profile-menu-item";
      item.type = "button";
      item.setAttribute("role", "menuitem");
      item.dataset.accountAuth = mode;
      item.textContent = label;
      menu.append(item);
    }
  }
  if (!topActions.contains(toggle)) topActions.append(toggle, menu);
}

function accountMenuLink(label, view) {
  const link = document.createElement("a");
  link.className = "profile-menu-item";
  link.href = `#${view}`;
  link.setAttribute("role", "menuitem");
  link.dataset.accountView = view;
  link.textContent = label;
  return link;
}

function applyTheme(theme) {
  document.documentElement.dataset.theme = ["light", "dark", "system"].includes(theme) ? theme : "system";
}

function renderComposer() {
  const composer = document.querySelector("#composer");
  const avatar = composer.querySelector(".composer-top > .avatar");
  avatar.replaceWith(makeAvatar(state.user || { initials: "G", color: "#8f78d6" }));
  composeInput.placeholder = state.user
    ? "What’s happening in your world?"
    : "Sign in to share a moment with your circle.";
  composeInput.disabled = !state.user;
  postMediaInput.disabled = !state.user;
  publishButton.disabled = !state.user || composeInput.value.trim().length === 0;
  if (!state.user) composeInput.value = "";
}

function relativeTime(timestamp) {
  const difference = Math.max(0, Date.now() - new Date(timestamp).getTime());
  const minutes = Math.floor(difference / 60_000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hr ago`;
  return `${Math.floor(hours / 24)} day ago`;
}

function createStoryButton(story) {
  const button = document.createElement("button");
  button.className = "story";
  button.type = "button";
  button.setAttribute("aria-label", `View ${story.user.name}'s story`);
  const ring = document.createElement("span");
  ring.className = "story-ring";
  ring.append(makeAvatar(story.user));
  const label = document.createElement("span");
  label.className = "story-label";
  label.textContent = story.user.name.split(" ")[0];
  button.append(ring, label);
  button.addEventListener("click", () => openStory(story));
  return button;
}

function renderStories() {
  const fragment = document.createDocumentFragment();
  const addButton = document.createElement("button");
  addButton.className = "story add-story";
  addButton.type = "button";
  addButton.setAttribute("aria-label", state.user ? "Add your story" : "Sign in to add a story");
  const ring = document.createElement("span");
  ring.className = "story-ring";
  ring.append(makeAvatar(state.user || { initials: "G", color: "#8f78d6" }));
  const plus = document.createElement("span");
  plus.className = "story-plus";
  plus.textContent = "+";
  ring.append(plus);
  const label = document.createElement("span");
  label.className = "story-label";
  label.textContent = "Your story";
  addButton.append(ring, label);
  addButton.addEventListener("click", () => {
    if (!state.user) {
      openAuth();
      return;
    }
    openStory(null);
  });
  fragment.append(addButton);
  state.stories.forEach(story => fragment.append(createStoryButton(story)));
  storyList.replaceChildren(fragment);
}

function openStory(story) {
  state.story = story;
  const isNewStory = !story;
  const user = story?.user ?? state.user;
  setAvatarContent(document.querySelector("#story-avatar"), user || { initials: "G", color: "#8f78d6" });
  const storyProfileButton = document.querySelector("#story-profile-button");
  storyProfileButton.hidden = !user?.id;
  if (user?.id) storyProfileButton.dataset.profileUserId = user.id;
  storyProfileButton.setAttribute("aria-label", `View ${user?.name ?? "user"}'s profile`);
  document.querySelector("#story-author").textContent = isNewStory ? "Your story" : story.user.name;
  document.querySelector("#story-message").textContent = story?.text ?? "";
  document.querySelector("#story-message").hidden = isNewStory;
  const storyMedia = document.querySelector("#story-media");
  storyMedia.replaceChildren();
  if (story?.mediaUrl) {
    const media = document.createElement(story.mediaType?.startsWith("video/") ? "video" : "img");
    media.src = story.mediaUrl;
    media.controls = story.mediaType?.startsWith("video/") ?? false;
    media.playsInline = true;
    if (media instanceof HTMLImageElement) media.alt = `Story photo shared by ${story.user.name}`;
    storyMedia.append(media);
  }
  document.querySelector(".story-view-foot").textContent = isNewStory
    ? "Your story will be visible for 24 hours"
    : `Posted ${relativeTime(story.createdAt)} · disappears after 24 hours`;
  storyForm.hidden = !isNewStory;
  storyForm.elements.text.value = "";
  storyMediaInput.value = "";
  updateMediaPreview(storyMediaInput, storyMediaPreview);
  storyDialog.showModal();
  if (isNewStory) storyForm.elements.text.focus();
}

function createComment(comment) {
  const row = document.createElement("div");
  row.className = "comment";
  row.append(makeProfileAvatarButton({
    id: comment.userId,
    name: comment.name,
    initials: initials(comment.name),
    color: comment.color,
    avatarUrl: comment.avatarUrl
  }));
  const bubble = document.createElement("div");
  bubble.className = "comment-bubble";
  const author = document.createElement("strong");
  author.textContent = comment.name;
  const text = document.createElement("span");
  text.textContent = comment.text;
  bubble.append(author, text);
  row.append(bubble);
  return row;
}

function createPostCard(post) {
  const card = document.createElement("article");
  card.className = "feed-card";
  card.dataset.postId = post.id;

  const head = document.createElement("div");
  head.className = "post-head";
  head.append(makeProfileAvatarButton(post.author));
  const meta = document.createElement("div");
  meta.className = "post-meta";
  const author = document.createElement("div");
  author.className = "post-author";
  author.textContent = post.author.name;
  const submeta = document.createElement("div");
  submeta.className = "post-submeta";
  submeta.textContent = `${relativeTime(post.createdAt)} · Public`;
  meta.append(author, submeta);
  head.append(meta);
  const more = document.createElement("button");
  more.className = "more-button";
  more.type = "button";
  more.setAttribute("aria-label", `More options for ${post.author.name}'s post`);
  more.textContent = "···";
  more.addEventListener("click", () => showToast("You’re all caught up with this post."));
  head.append(more);

  const copy = document.createElement("div");
  copy.className = "post-copy";
  copy.textContent = post.text;
  card.append(head, copy);
  if (post.mediaUrl) {
    const media = document.createElement(post.mediaType?.startsWith("video/") ? "video" : "img");
    media.className = "post-media";
    media.src = post.mediaUrl;
    media.controls = post.mediaType?.startsWith("video/") ?? false;
    media.playsInline = true;
    if (media instanceof HTMLImageElement) media.alt = `Photo shared by ${post.author.name}`;
    card.append(media);
  } else if (post.art && post.caption) {
    const art = document.createElement("div");
    art.className = `post-art art-${post.art}`;
    art.setAttribute("role", "img");
    art.setAttribute("aria-label", post.caption);
    const caption = document.createElement("span");
    caption.className = "art-caption";
    caption.textContent = post.caption;
    art.append(caption);
    card.append(art);
  }

  const stats = document.createElement("div");
  stats.className = "post-stats";
  const reaction = document.createElement("span");
  reaction.className = "reaction-summary";
  const bubbles = document.createElement("span");
  bubbles.className = "reaction-bubbles";
  bubbles.textContent = "💜 ✨";
  bubbles.setAttribute("aria-hidden", "true");
  const likes = document.createElement("span");
  likes.textContent = `${post.likes} ${post.likes === 1 ? "appreciation" : "appreciations"}`;
  reaction.append(bubbles, likes);
  const commentsCount = document.createElement("span");
  commentsCount.textContent = `${post.comments.length} ${post.comments.length === 1 ? "reply" : "replies"}`;
  stats.append(reaction, commentsCount);

  const actions = document.createElement("div");
  actions.className = "post-actions";
  const likeButton = document.createElement("button");
  likeButton.className = `action-button${post.liked ? " liked" : ""}`;
  likeButton.type = "button";
  likeButton.dataset.action = "like";
  likeButton.setAttribute("aria-pressed", String(post.liked));
  likeButton.textContent = `${post.liked ? "♥" : "♡"} Appreciate`;
  likeButton.disabled = state.pendingPostActions?.has(`${post.id}:like`) ?? false;
  const commentButton = document.createElement("button");
  commentButton.className = "action-button";
  commentButton.type = "button";
  commentButton.dataset.action = "comment";
  commentButton.textContent = "▱ Reply";
  const shareButton = document.createElement("button");
  shareButton.className = "action-button";
  shareButton.type = "button";
  shareButton.dataset.action = "share";
  shareButton.textContent = post.shared ? "✓ Shared" : "↗ Share";
  const saveButton = document.createElement("button");
  saveButton.className = `action-button${post.saved ? " saved" : ""}`;
  saveButton.type = "button";
  saveButton.dataset.action = "save";
  saveButton.setAttribute("aria-pressed", String(post.saved));
  saveButton.textContent = post.saved ? "▣ Saved" : "▢ Save";
  saveButton.disabled = state.pendingPostActions?.has(`${post.id}:save`) ?? false;
  shareButton.disabled = state.pendingPostActions?.has(`${post.id}:share`) ?? false;
  actions.append(likeButton, commentButton, shareButton, saveButton);

  const comments = document.createElement("div");
  comments.className = "comments";
  comments.hidden = !post.showComments;
  post.comments.forEach(comment => comments.append(createComment(comment)));
  const commentForm = document.createElement("form");
  commentForm.className = "comment-form";
  const commentInput = document.createElement("input");
  commentInput.name = "comment";
  commentInput.maxLength = 180;
  commentInput.placeholder = state.user ? "Write a kind reply…" : "Sign in to reply…";
  commentInput.setAttribute("aria-label", `Reply to ${post.author.name}`);
  commentInput.disabled = !state.user;
  const sendButton = document.createElement("button");
  sendButton.type = "submit";
  sendButton.textContent = "Send";
  sendButton.disabled = !state.user;
  commentForm.append(commentInput, sendButton);
  comments.append(commentForm);
  card.append(stats, actions, comments);
  card.dataset.renderKey = JSON.stringify([post, Boolean(state.user)]);
  return card;
}

function renderPostList(list, posts, emptyMessage) {
  const activeElement = document.activeElement;
  const focusedCard = list.contains(activeElement) ? activeElement.closest(".feed-card") : null;
  const focusPostId = focusedCard?.dataset.postId;
  const focusSelector = activeElement?.dataset.action
    ? `button[data-action="${activeElement.dataset.action}"]`
    : activeElement?.matches(".comment-form input") ? ".comment-form input" : null;
  const existing = new Map(Array.from(list.querySelectorAll(".feed-card"))
    .map(card => [card.dataset.postId, card]));

  if (!posts.length) {
    const message = list.querySelector(".empty-state");
    if (message?.textContent === emptyMessage) return;
    const empty = document.createElement("div");
    empty.className = "empty-state";
    empty.textContent = emptyMessage;
    list.replaceChildren(empty);
    return;
  }

  const empty = list.querySelector(".empty-state");
  if (empty) empty.remove();
  const retained = new Set();
  posts.forEach((post, index) => {
    let card = existing.get(post.id);
    const renderKey = JSON.stringify([post, Boolean(state.user)]);
    if (!card || card.dataset.renderKey !== renderKey) {
      const replacement = createPostCard(post);
      if (card) {
        replacement.classList.add("post-card-updated");
        card.replaceWith(replacement);
      }
      card = replacement;
    }
    retained.add(post.id);
    const currentChild = list.children[index];
    if (currentChild !== card) list.insertBefore(card, currentChild ?? null);
  });
  existing.forEach((card, postId) => {
    if (!retained.has(postId)) card.remove();
  });
  if (focusPostId && focusSelector) {
    list.querySelector(`[data-post-id="${CSS.escape(focusPostId)}"] ${focusSelector}`)
      ?.focus({ preventScroll: true });
  }
}

function renderFeed() {
  const search = state.search.trim().toLocaleLowerCase();
  const shown = state.posts.filter(post => {
    const matchesCircle = state.activeView !== "home"
      || state.filter !== "following" || post.following || post.author.id === state.user?.id;
    const matchesSearch = !search || `${post.author.name} ${post.text}`.toLocaleLowerCase().includes(search);
    return matchesCircle && matchesSearch;
  });
  const emptyMessage = state.loading
    ? "Loading moments…"
    : state.activeView === "saved" ? "Saved posts will show up here."
      : search ? "No moments match your search yet." : "No new moments here just yet.";
  renderPostList(feedList, shown, emptyMessage);
  renderProfilePosts();
}

function updateRenderedPost(post, focusSelector = null, focusList = null) {
  const activeElement = document.activeElement;
  const activeAction = activeElement?.closest(".feed-card")?.dataset.postId === post.id
    ? activeElement.dataset.action
    : null;
  const targetList = focusList || activeElement?.closest(".feed-list");
  const selector = focusSelector || (activeAction ? `button[data-action="${activeAction}"]` : null);
  let targetToFocus = null;
  for (const list of [
    feedList,
    document.querySelector("#profile-posts"),
    document.querySelector("#user-profile-posts")
  ]) {
    const card = Array.from(list.querySelectorAll(".feed-card"))
      .find(item => item.dataset.postId === post.id);
    if (!card) continue;
    const replacement = createPostCard(post);
    replacement.classList.add("post-card-updated");
    card.replaceWith(replacement);
    if (selector && list === targetList) targetToFocus = replacement.querySelector(selector);
  }
  targetToFocus?.focus({ preventScroll: true });
}

function renderFeatureDemo() {
  const { liked, likes, saved, updates, appUpdates, lastAppUpdate } = state.featureDemo;
  const likeButton = featureDemo.querySelector('[data-demo-action="like"]');
  const saveButton = featureDemo.querySelector('[data-demo-action="save"]');
  likeButton.setAttribute("aria-pressed", String(liked));
  likeButton.classList.toggle("active", liked);
  likeButton.firstChild.textContent = liked ? "♥ Appreciate " : "♡ Appreciate ";
  document.querySelector("#demo-like-count").textContent = String(likes);
  saveButton.setAttribute("aria-pressed", String(saved));
  saveButton.classList.toggle("active", saved);
  saveButton.textContent = saved ? "▣ Saved" : "▢ Save";
  document.querySelector("#demo-state-output").textContent = JSON.stringify({
    liked,
    likes,
    saved,
    app: {
      view: state.activeView,
      filter: state.filter,
      signedIn: Boolean(state.user),
      posts: state.posts.length,
      likedPosts: state.posts.filter(post => post.liked).length,
      savedPosts: state.posts.filter(post => post.saved).length,
      replies: state.posts.reduce((total, post) => total + post.comments.length, 0),
      stories: state.stories.length,
      uiUpdates: appUpdates,
      lastChange: lastAppUpdate || null
    }
  }, null, 2);
  document.querySelector("#demo-update-message").textContent = lastAppUpdate
    ? `App DOM updated · ${lastAppUpdate} · ${appUpdates} live ${appUpdates === 1 ? "update" : "updates"}`
    : updates
      ? `Preview updated · ${updates} ${updates === 1 ? "interaction" : "interactions"}`
      : "Use any part of the app to see live updates…";
}

function recordFeatureApplicationUpdate(target) {
  const element = target instanceof Element ? target : target?.parentElement;
  if (!element || featureDemo.contains(element)) return;
  const region = element.closest("[id]");
  const source = region?.id.replace(/-/g, " ") || element.tagName.toLocaleLowerCase();
  state.featureDemo.appUpdates += 1;
  state.featureDemo.lastAppUpdate = source;
  renderFeatureDemo();
}

function renderProfilePosts() {
  const list = document.querySelector("#profile-posts");
  if (!list) return;
  renderPostList(list, state.profilePosts, "Your posts will appear here when you share your first moment.");
}

async function loadFeed() {
  state.loading = true;
  renderFeed();
  try {
    const result = await api(`/posts?filter=for-you&search=${encodeURIComponent(state.search)}`);
    const expanded = new Set(state.posts.filter(post => post.showComments).map(post => post.id));
    state.posts = result.posts.map(post => ({
      ...post,
      shared: post.shared,
      showComments: expanded.has(post.id)
    }));
    state.loading = false;
    renderFeed();
  } catch (error) {
    state.loading = false;
    renderFeed();
    showToast(error.message);
  }
}

async function loadSavedPosts() {
  state.loading = true;
  renderFeed();
  try {
    const result = await api("/saved");
    state.posts = result.posts.map(post => ({ ...post, saved: true, showComments: false }));
    state.loading = false;
    renderFeed();
  } catch (error) {
    state.loading = false;
    renderFeed();
    if (error instanceof ApiError && error.status === 401) openAuth();
    else showToast(error.message);
  }
}

function renderCommunities(communities) {
  state.communities = communities;
  state.communitiesLoaded = true;
  const list = document.querySelector("#communities-list");
  const fragment = document.createDocumentFragment();
  if (!communities.length) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    empty.textContent = "No one else has joined your community yet.";
    fragment.append(empty);
  }
  communities.forEach(person => {
    const card = document.createElement("article");
    card.className = "community-card";
    card.append(makeProfileAvatarButton(person));
    const details = document.createElement("div");
    details.className = "community-details";
    const name = document.createElement("strong");
    name.textContent = person.name;
    const followers = document.createElement("span");
    followers.textContent = `${person.followers} ${person.followers === 1 ? "follower" : "followers"}`;
    details.append(name, followers);
    const button = document.createElement("button");
    button.className = person.following ? "community-follow following" : "community-follow";
    button.type = "button";
    button.dataset.userId = person.id;
    button.textContent = person.following ? "Following" : "Follow";
    button.setAttribute("aria-pressed", String(person.following));
    card.append(details, button);
    fragment.append(card);
  });
  list.replaceChildren(fragment);
}

function updateCommunityCard(card, person, pending = false) {
  const button = card.querySelector("button[data-user-id]");
  const followers = card.querySelector(".community-details span");
  button.className = person.following ? "community-follow following" : "community-follow";
  button.textContent = person.following ? "Following" : "Follow";
  button.setAttribute("aria-pressed", String(person.following));
  button.disabled = pending;
  followers.textContent = `${person.followers} ${person.followers === 1 ? "follower" : "followers"}`;
}

async function loadCommunities() {
  const list = document.querySelector("#communities-list");
  if (!state.communitiesLoaded) {
    list.replaceChildren(Object.assign(document.createElement("div"), {
      className: "empty-state",
      textContent: "Loading your community…"
    }));
  }
  try {
    const result = await api("/communities");
    renderCommunities(result.communities);
  } catch (error) {
    list.replaceChildren();
    if (error instanceof ApiError && error.status === 401) openAuth();
    else showToast(error.message);
  }
}

function renderPublicProfile() {
  const profile = state.publicProfile;
  if (!profile) return;
  const { user, stats, posts } = profile;
  document.querySelector("#user-profile-title").textContent = user.name;
  setAvatarContent(document.querySelector("#user-profile-avatar"), user);
  document.querySelector("#user-profile-name").textContent = user.name;
  document.querySelector("#user-profile-bio").textContent = user.bio || "This person hasn't added an about section yet.";
  document.querySelector("#user-profile-post-count").textContent = stats.posts;
  document.querySelector("#user-profile-follower-count").textContent = stats.followers;
  document.querySelector("#user-profile-following-count").textContent = stats.following;

  const followButton = document.querySelector("#user-profile-follow");
  const isOwnProfile = user.id === state.user?.id;
  followButton.hidden = isOwnProfile;
  followButton.disabled = false;
  followButton.className = user.following ? "community-follow following" : "community-follow";
  followButton.textContent = user.following ? "Following" : "Follow";
  followButton.setAttribute("aria-pressed", String(user.following));
  followButton.setAttribute("aria-label", `${user.following ? "Unfollow" : "Follow"} ${user.name}`);

  const list = document.querySelector("#user-profile-posts");
  const fragment = document.createDocumentFragment();
  if (!posts.length) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    empty.textContent = "No posts to show yet.";
    fragment.append(empty);
  } else {
    posts.forEach(post => fragment.append(createPostCard(post)));
  }
  list.replaceChildren(fragment);
}

async function loadPublicProfile(userId) {
  const requestId = ++state.publicProfileRequest;
  state.publicProfile = null;
  document.querySelector("#user-profile-title").textContent = "Loading profile…";
  document.querySelector("#user-profile-posts").replaceChildren(Object.assign(document.createElement("div"), {
    className: "empty-state",
    textContent: "Loading posts…"
  }));
  try {
    const result = await api(`/users/${encodeURIComponent(userId)}`);
    if (requestId !== state.publicProfileRequest || state.viewedProfileId !== userId) return;
    state.publicProfile = {
      ...result,
      posts: result.posts.map(post => ({ ...post, showComments: false }))
    };
    renderPublicProfile();
  } catch (error) {
    if (requestId !== state.publicProfileRequest || state.viewedProfileId !== userId) return;
    document.querySelector("#user-profile-title").textContent = "Profile unavailable";
    document.querySelector("#user-profile-posts").replaceChildren(Object.assign(document.createElement("div"), {
      className: "empty-state",
      textContent: error.message
    }));
    showToast(error.message);
  }
}

function setProfileTab(tab) {
  state.profileTab = tab === "settings" ? "settings" : "posts";
  const showingPosts = state.profileTab === "posts";
  document.querySelector("#profile-posts-tab").classList.toggle("active", showingPosts);
  document.querySelector("#profile-posts-tab").setAttribute("aria-selected", String(showingPosts));
  document.querySelector("#profile-settings-tab").classList.toggle("active", !showingPosts);
  document.querySelector("#profile-settings-tab").setAttribute("aria-selected", String(!showingPosts));
  document.querySelector("#profile-posts-panel").hidden = !showingPosts;
  document.querySelector("#profile-settings-panel").hidden = showingPosts;
}

function setSettingsTab(tab) {
  state.settingsTab = ["profile", "app", "security"].includes(tab) ? tab : "profile";
  document.querySelectorAll("[data-settings-tab]").forEach(button => {
    const active = button.dataset.settingsTab === state.settingsTab;
    button.classList.toggle("active", active);
    button.setAttribute("aria-selected", String(active));
  });
  document.querySelectorAll("[data-settings-panel]").forEach(panel => {
    panel.hidden = panel.dataset.settingsPanel !== state.settingsTab;
  });
}

async function loadProfile() {
  if (!state.user) {
    openAuth();
    return;
  }
  try {
    const result = await api("/profile");
    state.user = result.user;
    state.profilePosts = result.posts.map(post => ({ ...post, showComments: false }));
    state.posts = [...state.profilePosts];
    renderHeader();
    setAvatarContent(document.querySelector("#profile-avatar"), result.user);
    document.querySelector("#profile-display-name").textContent = result.user.name;
    document.querySelector("#profile-email").textContent = result.user.email;
    document.querySelector("#profile-bio").textContent = result.user.bio || "Add a short bio in Profile settings.";
    document.querySelector("#profile-post-count").textContent = result.stats.posts;
    document.querySelector("#profile-follower-count").textContent = result.stats.followers;
    document.querySelector("#profile-following-count").textContent = result.stats.following;
    const profileForm = document.querySelector("#profile-settings-form");
    profileForm.elements.name.value = result.user.name;
    profileForm.elements.bio.value = result.user.bio;
    profileForm.elements.color.value = result.user.color;
    updateAvatarPreview();
    const appForm = document.querySelector("#app-settings-form");
    appForm.elements.theme.value = result.user.theme;
    appForm.elements.liveUpdates.checked = result.user.liveUpdates;
    applyTheme(result.user.theme);
    renderProfilePosts();
    renderFeed();
  } catch (error) {
    showToast(error.message);
  }
}

async function setActiveView(view) {
  const profileRoute = /^user\/([^/]+)$/.exec(view);
  let profileId = null;
  if (profileRoute) {
    try {
      profileId = decodeURIComponent(profileRoute[1]);
    } catch {
      showToast("That profile link is invalid.");
      window.location.hash = "home";
      return;
    }
  }
  const infoViews = ["about", "guidelines", "privacy"];
  const allowedViews = ["home", "discover", "communities", "saved", "profile", ...infoViews];
  if (profileRoute) {
    state.activeView = "user-profile";
    state.viewedProfileId = profileId;
  } else {
    state.activeView = allowedViews.includes(view) ? view : "home";
    state.viewedProfileId = null;
  }
  if (!state.user && ["communities", "saved", "profile"].includes(state.activeView)) {
    state.activeView = "home";
    window.location.hash = "home";
    openAuth();
  }
  document.querySelectorAll(".nav-link[data-view]").forEach(link => {
    const active = link.dataset.view === state.activeView;
    link.classList.toggle("active", active);
    if (active) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  });
  const homeOnly = [
    document.querySelector(".welcome"),
    featureDemo,
    document.querySelector("#stories-card"),
    document.querySelector("#composer")
  ];
  homeOnly.forEach(element => { element.hidden = state.activeView !== "home"; });
  document.querySelector("#communities-view").hidden = state.activeView !== "communities";
  document.querySelector("#profile-view").hidden = state.activeView !== "profile";
  document.querySelector("#user-profile-view").hidden = state.activeView !== "user-profile";
  document.querySelector("#info-view").hidden = !infoViews.includes(state.activeView);
  document.querySelectorAll("[data-info-panel]").forEach(panel => {
    panel.hidden = panel.dataset.infoPanel !== state.activeView;
  });
  document.querySelectorAll("[data-info-link]").forEach(link => {
    const active = link.dataset.infoLink === state.activeView;
    link.classList.toggle("active", active);
    if (link.matches('[role="tab"]')) link.setAttribute("aria-selected", String(active));
  });
  document.querySelector("#info-title").textContent = ({
    about: "About Gather",
    guidelines: "Community guidelines",
    privacy: "Privacy"
  })[state.activeView] || "About Gather";
  const hideFeed = ["communities", "profile", "user-profile", ...infoViews].includes(state.activeView);
  document.querySelector("#feed-list").hidden = hideFeed;
  const toolbar = document.querySelector(".feed-toolbar");
  toolbar.hidden = hideFeed;
  document.querySelector(".live-row").hidden = ["communities", "saved", "profile", "user-profile", ...infoViews].includes(state.activeView);
  document.querySelector("#feed-title").textContent = ({
    home: "Happening now",
    discover: "Discover moments",
    saved: "Your saved posts"
  })[state.activeView] || "Happening now";
  document.querySelector(".tabs").hidden = state.activeView !== "home";
  document.querySelector("#communities-view").hidden = state.activeView !== "communities";
  document.querySelector("#profile-view").hidden = state.activeView !== "profile";
  document.querySelector("#user-profile-view").hidden = state.activeView !== "user-profile";
  setProfileTab(state.profileTab);
  setSettingsTab(state.settingsTab);

  if (state.activeView === "communities") {
    await loadCommunities();
  } else if (state.activeView === "saved") {
    await loadSavedPosts();
  } else if (state.activeView === "profile") {
    await loadProfile();
  } else if (state.activeView === "user-profile") {
    await loadPublicProfile(state.viewedProfileId);
  } else if (infoViews.includes(state.activeView)) {
    return;
  } else {
    await loadFeed();
  }
}

async function loadStories() {
  try {
    const result = await api("/stories");
    state.stories = result.stories;
    renderStories();
  } catch (error) {
    showToast(error.message);
  }
}

function scheduleRefresh() {
  window.clearTimeout(refreshTimer);
  refreshTimer = window.setTimeout(() => {
    if (state.activeView === "saved") loadSavedPosts();
    else if (state.activeView === "communities") loadCommunities();
    else loadFeed();
    if (state.activeView === "home") loadStories();
  }, 120);
}

function connectLiveFeed() {
  const liveUpdatesDisabled = state.user && !state.user.liveUpdates;
  if (liveUpdatesDisabled) {
    window.clearInterval(liveRefreshTimer);
    liveRefreshTimer = null;
    liveIndicator.classList.add("paused");
    liveMessage.textContent = "Feed refreshes are off in app settings";
    pauseButton.hidden = true;
    return;
  }
  pauseButton.hidden = false;
  if (state.paused || liveRefreshTimer) return;
  liveIndicator.classList.remove("paused");
  liveMessage.textContent = "Live feed · refreshes every 30 seconds";
  liveRefreshTimer = window.setInterval(() => {
    if (document.visibilityState === "hidden") return;
    if (state.activeView === "saved") loadSavedPosts();
    else if (state.activeView === "communities") loadCommunities();
    else loadFeed();
    if (state.activeView === "home") loadStories();
  }, 30_000);
}

function setFeedPaused(paused) {
  state.paused = paused;
  liveIndicator.classList.toggle("paused", paused);
  liveMessage.textContent = paused ? "Live feed paused · your place is saved" : "Live feed · refreshes every 30 seconds";
  pauseButton.textContent = paused ? "Resume feed" : "Pause feed";
  pauseButton.setAttribute("aria-pressed", String(paused));
  if (paused) {
    window.clearInterval(liveRefreshTimer);
    liveRefreshTimer = null;
  } else {
    connectLiveFeed();
    loadFeed();
    loadStories();
  }
}

async function updateSession(user) {
  state.user = user;
  applyTheme(user?.theme ?? "system");
  if (!user && state.filter === "following") {
    state.filter = "for-you";
    document.querySelector("#for-you-tab").classList.add("active");
    document.querySelector("#for-you-tab").setAttribute("aria-selected", "true");
    document.querySelector("#following-tab").classList.remove("active");
    document.querySelector("#following-tab").setAttribute("aria-selected", "false");
  }
  renderHeader();
  renderComposer();
  renderStories();
  if (!user && ["communities", "saved", "profile"].includes(state.activeView)) {
    state.activeView = "home";
    window.location.hash = "home";
  }
  const currentView = state.activeView === "user-profile" && state.viewedProfileId
    ? `user/${encodeURIComponent(state.viewedProfileId)}`
    : state.pendingView || state.activeView;
  if (state.pendingView) window.location.hash = state.pendingView;
  state.pendingView = null;
  await setActiveView(currentView);
  await loadStories();
}

async function logout() {
  try {
    await api("/auth/logout", { method: "POST" });
    await updateSession(null);
    showToast("You’ve signed out.");
  } catch (error) {
    showToast(error.message);
  }
}

async function handlePostAction(event) {
  const button = event.target.closest("button[data-action]");
  if (!button) return;
  const postId = button.closest(".feed-card")?.dataset.postId;
  const post = state.posts.find(item => item.id === postId)
    ?? state.publicProfile?.posts.find(item => item.id === postId);
  const postList = button.closest(".feed-list");
  if (!post) return;

  if (!state.user && button.dataset.action !== "comment") {
    openAuth();
    return;
  }
  if (!state.user && button.dataset.action === "comment") {
    openAuth();
    return;
  }

  if (button.dataset.action === "like") {
    const previousLiked = post.liked;
    const previousLikes = post.likes;
    const actionKey = `${post.id}:like`;
    if (state.pendingPostActions.has(actionKey)) return;
    state.pendingPostActions.add(actionKey);
    post.liked = !previousLiked;
    post.likes += post.liked ? 1 : -1;
    updateRenderedPost(post, `button[data-action="${button.dataset.action}"]`, postList);
    try {
      const result = await api(`/posts/${encodeURIComponent(post.id)}/like`, { method: "POST" });
      post.liked = result.liked;
      post.likes = result.likes;
    } catch (error) {
      post.liked = previousLiked;
      post.likes = previousLikes;
      if (error instanceof ApiError && error.status === 401) openAuth();
      else showToast(error.message);
    } finally {
      state.pendingPostActions.delete(actionKey);
      updateRenderedPost(post, `button[data-action="${button.dataset.action}"]`, postList);
    }
  } else if (button.dataset.action === "comment") {
    post.showComments = !post.showComments;
    updateRenderedPost(post, post.showComments ? ".comment-form input" : null, postList);
  } else if (button.dataset.action === "share") {
    const actionKey = `${post.id}:share`;
    if (state.pendingPostActions.has(actionKey)) return;
    state.pendingPostActions.add(actionKey);
    updateRenderedPost(post, `button[data-action="${button.dataset.action}"]`, postList);
    try {
      await api(`/posts/${encodeURIComponent(post.id)}/share`, { method: "POST" });
      post.shared = true;
      showToast("Shared with your circle.");
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) openAuth();
      else showToast(error.message);
    } finally {
      state.pendingPostActions.delete(actionKey);
      updateRenderedPost(post, `button[data-action="${button.dataset.action}"]`, postList);
    }
  } else if (button.dataset.action === "save") {
    const previousSaved = post.saved;
    const previousIndex = state.posts.indexOf(post);
    const actionKey = `${post.id}:save`;
    if (state.pendingPostActions.has(actionKey)) return;
    state.pendingPostActions.add(actionKey);
    post.saved = !previousSaved;
    if (state.activeView === "saved" && !post.saved) {
      state.posts = state.posts.filter(item => item.id !== post.id);
    }
    updateRenderedPost(post, `button[data-action="${button.dataset.action}"]`, postList);
    try {
      const result = await api(`/posts/${encodeURIComponent(post.id)}/save`, { method: "POST" });
      post.saved = result.saved;
      if (state.activeView === "saved" && !result.saved) {
        state.posts = state.posts.filter(item => item.id !== post.id);
      }
      if (state.activeView === "saved" && !result.saved) {
        feedList.querySelector(`[data-post-id="${CSS.escape(post.id)}"]`)?.remove();
        if (!feedList.querySelector(".feed-card")) renderFeed();
      } else {
        updateRenderedPost(post, `button[data-action="${button.dataset.action}"]`, postList);
      }
      showToast(result.saved ? "Post saved for later." : "Post removed from saved.");
    } catch (error) {
      post.saved = previousSaved;
      if (state.activeView === "saved" && previousSaved && !state.posts.includes(post)) {
        state.posts.splice(previousIndex, 0, post);
      }
      updateRenderedPost(post, `button[data-action="${button.dataset.action}"]`, postList);
      if (error instanceof ApiError && error.status === 401) openAuth();
      else showToast(error.message);
    } finally {
      state.pendingPostActions.delete(actionKey);
      updateRenderedPost(post, `button[data-action="${button.dataset.action}"]`, postList);
    }
  }
}
feedList.addEventListener("click", handlePostAction);
document.querySelector("#profile-posts").addEventListener("click", handlePostAction);
document.querySelector("#user-profile-posts").addEventListener("click", handlePostAction);

document.querySelector("#communities-list").addEventListener("click", async event => {
  const button = event.target.closest("button[data-user-id]");
  if (!button) return;
  const card = button.closest(".community-card");
  const person = state.communities.find(item => item.id === button.dataset.userId);
  if (!person) return;
  const previousFollowing = person.following;
  const previousFollowers = person.followers;
  person.following = !previousFollowing;
  person.followers += person.following ? 1 : -1;
  updateCommunityCard(card, person, true);
  try {
    const result = await api(`/users/${encodeURIComponent(person.id)}/follow`, { method: "POST" });
    person.following = result.following;
    person.followers = previousFollowers + (result.following ? 1 : -1);
    updateCommunityCard(card, person);
  } catch (error) {
    person.following = previousFollowing;
    person.followers = previousFollowers;
    updateCommunityCard(card, person);
    if (error instanceof ApiError && error.status === 401) openAuth();
    else showToast(error.message);
  }
});

document.querySelector("#user-profile-follow").addEventListener("click", async event => {
  const button = event.currentTarget;
  const profile = state.publicProfile;
  if (!profile || profile.user.id === state.user?.id) return;
  if (!state.user) {
    openAuth();
    return;
  }
  const wasFollowing = profile.user.following;
  profile.user.following = !wasFollowing;
  profile.stats.followers += profile.user.following ? 1 : -1;
  button.className = profile.user.following ? "community-follow following" : "community-follow";
  button.textContent = profile.user.following ? "Following" : "Follow";
  button.setAttribute("aria-pressed", String(profile.user.following));
  button.setAttribute("aria-label", `${profile.user.following ? "Unfollow" : "Follow"} ${profile.user.name}`);
  document.querySelector("#user-profile-follower-count").textContent = profile.stats.followers;
  button.disabled = true;
  try {
    const result = await api(`/users/${encodeURIComponent(profile.user.id)}/follow`, { method: "POST" });
    profile.user.following = result.following;
    profile.stats.followers += Number(result.following) - Number(!wasFollowing);
  } catch (error) {
    profile.user.following = wasFollowing;
    profile.stats.followers += Number(wasFollowing) - Number(!wasFollowing);
    if (error instanceof ApiError && error.status === 401) openAuth();
    else showToast(error.message);
  } finally {
    button.disabled = false;
    button.className = profile.user.following ? "community-follow following" : "community-follow";
    button.textContent = profile.user.following ? "Following" : "Follow";
    button.setAttribute("aria-pressed", String(profile.user.following));
    button.setAttribute("aria-label", `${profile.user.following ? "Unfollow" : "Follow"} ${profile.user.name}`);
    document.querySelector("#user-profile-follower-count").textContent = profile.stats.followers;
  }
});

async function handleCommentSubmit(event) {
  if (!event.target.matches(".comment-form")) return;
  event.preventDefault();
  if (!state.user) {
    openAuth();
    return;
  }
  const card = event.target.closest(".feed-card");
  const post = state.posts.find(item => item.id === card.dataset.postId)
    ?? state.publicProfile?.posts.find(item => item.id === card.dataset.postId);
  const postList = event.target.closest(".feed-list");
  const text = event.target.elements.comment.value.trim();
  if (!post || !text) return;

  const submit = event.target.querySelector("button[type=submit]");
  submit.disabled = true;
  try {
    const result = await api(`/posts/${encodeURIComponent(post.id)}/comments`, {
      method: "POST",
      body: { text }
    });
    post.comments.push(result.comment);
    post.showComments = true;
    updateRenderedPost(post, ".comment-form input", postList);
  } catch (error) {
    submit.disabled = false;
    if (error instanceof ApiError && error.status === 401) openAuth();
    else showToast(error.message);
  }
}
feedList.addEventListener("submit", handleCommentSubmit);
document.querySelector("#profile-posts").addEventListener("submit", handleCommentSubmit);
document.querySelector("#user-profile-posts").addEventListener("submit", handleCommentSubmit);

document.querySelector("#composer").addEventListener("submit", async event => {
  event.preventDefault();
  if (!state.user) {
    openAuth();
    return;
  }
  const text = composeInput.value.trim();
  const file = postMediaInput.files?.[0];
  if (!text && !file) {
    showToast("Write a post or attach a photo or video.");
    return;
  }
  publishButton.disabled = true;
  try {
    const uploadedMedia = await uploadMedia(file, "post");
    const body = state.blobUploadsEnabled
      ? { text, media: uploadedMedia }
      : mediaFormData(text, file);
    const result = await api("/posts", { method: "POST", body });
    composeInput.value = "";
    postMediaInput.value = "";
    document.querySelector("#remove-post-media").hidden = true;
    updateMediaPreview(postMediaInput, postMediaPreview);
    const post = { ...result.post, showComments: false };
    state.posts.unshift(post);
    const matchesCircle = state.filter !== "following" || post.following || post.author.id === state.user.id;
    const matchesSearch = !state.search.trim()
      || `${post.author.name} ${post.text}`.toLocaleLowerCase().includes(state.search.trim().toLocaleLowerCase());
    if (matchesCircle && matchesSearch) {
      feedList.querySelector(".empty-state")?.remove();
      feedList.prepend(createPostCard(post));
    }
    showToast("Your moment is live.");
  } catch (error) {
    publishButton.disabled = false;
    if (error instanceof ApiError && error.status === 401) openAuth();
    else showToast(error.message);
  }
});

composeInput.addEventListener("input", () => {
  publishButton.disabled = !state.user
    || (composeInput.value.trim().length === 0 && !postMediaInput.files?.length);
});

postMediaInput.addEventListener("change", () => {
  updateMediaPreview(postMediaInput, postMediaPreview, true);
  publishButton.disabled = !state.user
    || (composeInput.value.trim().length === 0 && !postMediaInput.files?.length);
});

document.querySelector("#remove-post-media").addEventListener("click", () => {
  postMediaInput.value = "";
  document.querySelector("#remove-post-media").hidden = true;
  updateMediaPreview(postMediaInput, postMediaPreview);
  publishButton.disabled = !state.user || composeInput.value.trim().length === 0;
});

searchInput.addEventListener("input", () => {
  state.search = searchInput.value;
  window.clearTimeout(refreshTimer);
  refreshTimer = window.setTimeout(() => {
    if (state.activeView === "communities") return;
    if (state.activeView === "saved") renderFeed();
    else loadFeed();
  }, 200);
});

featureDemo.addEventListener("click", event => {
  const button = event.target.closest("button[data-demo-action]");
  if (!button) return;
  if (button.dataset.demoAction === "like") {
    state.featureDemo.liked = !state.featureDemo.liked;
    state.featureDemo.likes += state.featureDemo.liked ? 1 : -1;
  } else if (button.dataset.demoAction === "save") {
    state.featureDemo.saved = !state.featureDemo.saved;
  }
  state.featureDemo.updates += 1;
  renderFeatureDemo();
});

document.querySelector("#for-you-tab").addEventListener("click", () => {
  state.filter = "for-you";
  document.querySelector("#for-you-tab").classList.add("active");
  document.querySelector("#for-you-tab").setAttribute("aria-selected", "true");
  document.querySelector("#following-tab").classList.remove("active");
  document.querySelector("#following-tab").setAttribute("aria-selected", "false");
  renderFeed();
});

document.querySelector("#following-tab").addEventListener("click", () => {
  if (!state.user) {
    openAuth();
    return;
  }
  state.filter = "following";
  document.querySelector("#following-tab").classList.add("active");
  document.querySelector("#following-tab").setAttribute("aria-selected", "true");
  document.querySelector("#for-you-tab").classList.remove("active");
  document.querySelector("#for-you-tab").setAttribute("aria-selected", "false");
  renderFeed();
});

pauseButton.addEventListener("click", () => setFeedPaused(!state.paused));
document.querySelector("#view-stories").addEventListener("click", () => {
  if (state.stories.length) openStory(state.stories[0]);
  else showToast("No stories to catch up on just yet.");
});
document.querySelector("#close-story").addEventListener("click", () => storyDialog.close());
storyDialog.addEventListener("click", event => {
  if (event.target === storyDialog) storyDialog.close();
});
document.querySelector("#close-auth").addEventListener("click", () => authDialog.close());
authDialog.addEventListener("click", event => {
  if (event.target === authDialog) authDialog.close();
});
document.querySelector("#auth-switch").addEventListener("click", () => {
  setAuthMode(state.authMode === "login" ? "register" : "login");
});
authForm.addEventListener("submit", async event => {
  event.preventDefault();
  authError.hidden = true;
  authSubmit.disabled = true;
  try {
    const path = state.authMode === "register" ? "/auth/register" : "/auth/login";
    const body = {
      email: authForm.elements.email.value,
      password: authPasswordInput.value
    };
    if (state.authMode === "register") body.name = authNameInput.value;
    const result = await api(path, { method: "POST", body });
    authForm.reset();
    authDialog.close();
    await updateSession(result.user);
    showToast(`Welcome${state.authMode === "register" ? " to Gather" : " back"}, ${result.user.name.split(" ")[0]}.`);
  } catch (error) {
    authError.textContent = error.message;
    authError.hidden = false;
  } finally {
    authSubmit.disabled = false;
  }
});

storyMediaInput.addEventListener("change", () => {
  updateMediaPreview(storyMediaInput, storyMediaPreview);
});

storyForm.addEventListener("submit", async event => {
  event.preventDefault();
  if (!state.user) {
    storyDialog.close();
    openAuth();
    return;
  }
  const form = event.currentTarget;
  const file = storyMediaInput.files?.[0];
  const text = form.elements.text.value.trim();
  if (!text && !file) {
    showToast("Write a story or attach a photo or video.");
    return;
  }
  const submit = form.querySelector("button[type=submit]");
  submit.disabled = true;
  try {
    const uploadedMedia = await uploadMedia(file, "story");
    const body = state.blobUploadsEnabled
      ? { text, media: uploadedMedia }
      : mediaFormData(text, file);
    await api("/stories", { method: "POST", body });
    storyDialog.close();
    storyMediaInput.value = "";
    updateMediaPreview(storyMediaInput, storyMediaPreview);
    await loadStories();
    showToast("Your story is live for 24 hours.");
  } catch (error) {
    showToast(error.message);
  } finally {
    submit.disabled = false;
  }
});

document.querySelectorAll(".tool-button").forEach(button => {
  button.addEventListener("click", event => {
    if (button.matches(".media-picker")) return;
    showToast(button.title || "That feature is coming soon.");
  });
});

document.querySelectorAll(".nav-link[data-view]").forEach(link => {
  link.addEventListener("click", () => {
    const hash = `#${link.dataset.view}`;
    if (window.location.hash === hash) setActiveView(link.dataset.view);
  });
});
document.querySelectorAll("[data-info-link]").forEach(link => {
  link.addEventListener("click", () => {
    const hash = `#${link.dataset.infoLink}`;
    if (window.location.hash === hash) setActiveView(link.dataset.infoLink);
  });
});
window.addEventListener("hashchange", () => {
  setActiveView(window.location.hash.slice(1));
});

function navigateToUserProfile(userId) {
  if (state.user?.id === userId) {
    state.profileTab = "posts";
    if (window.location.hash === "#profile") setActiveView("profile");
    else window.location.hash = "profile";
    return;
  }
  const route = `user/${encodeURIComponent(userId)}`;
  if (window.location.hash === `#${route}`) setActiveView(route);
  else window.location.hash = route;
}

document.addEventListener("click", event => {
  const profileTrigger = event.target.closest("[data-profile-user-id]");
  if (profileTrigger) {
    if (profileTrigger.closest("#story-dialog")) storyDialog.close();
    navigateToUserProfile(profileTrigger.dataset.profileUserId);
  }
});
document.querySelector("#back-to-feed").addEventListener("click", () => {
  window.location.hash = "home";
});
document.querySelector("#info-back-home").addEventListener("click", () => {
  window.location.hash = "home";
});
document.querySelectorAll("[data-info-action]").forEach(button => {
  button.addEventListener("click", () => {
    if (button.dataset.infoAction === "home") {
      window.location.hash = "home";
    } else if (button.dataset.infoAction === "settings") {
      state.profileTab = "settings";
      if (!state.user) {
        state.pendingView = "profile";
        openAuth();
        return;
      }
      window.location.hash = "profile";
    }
  });
});

const profileMenuToggle = document.querySelector("#profile-menu-toggle");
const profileMenu = document.querySelector("#profile-menu");
function closeProfileMenu() {
  profileMenu.hidden = true;
  profileMenuToggle.setAttribute("aria-expanded", "false");
}
profileMenuToggle.addEventListener("click", () => {
  profileMenu.hidden = !profileMenu.hidden;
  profileMenuToggle.setAttribute("aria-expanded", String(!profileMenu.hidden));
});
document.addEventListener("click", event => {
  if (!event.target.closest(".account-menu")) closeProfileMenu();
});
profileMenu.addEventListener("click", event => {
  const authAction = event.target.closest("[data-account-auth]");
  const settingsAction = event.target.closest("[data-account-settings]");
  const signOutAction = event.target.closest("[data-account-signout]");
  const viewLink = event.target.closest("[data-account-view]");
  if (authAction) {
    openAuth(authAction.dataset.accountAuth);
    closeProfileMenu();
  } else if (settingsAction) {
    state.profileTab = "settings";
    closeProfileMenu();
    if (window.location.hash === "#profile") setActiveView("profile");
    else window.location.hash = "profile";
  } else if (signOutAction) {
    closeProfileMenu();
    logout();
  } else if (viewLink) {
    closeProfileMenu();
    if (window.location.hash === `#${viewLink.dataset.accountView}`) {
      if (viewLink.dataset.accountView === "profile") state.profileTab = "posts";
      setActiveView(viewLink.dataset.accountView);
    }
  }
});
document.querySelector("#profile-signout").addEventListener("click", logout);
document.querySelector("#profile-posts-tab").addEventListener("click", () => setProfileTab("posts"));
document.querySelector("#profile-settings-tab").addEventListener("click", () => setProfileTab("settings"));
document.querySelectorAll("[data-settings-tab]").forEach(button => {
  button.addEventListener("click", () => setSettingsTab(button.dataset.settingsTab));
});
document.querySelector("#profile-settings-form").addEventListener("submit", async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const message = document.querySelector("#profile-settings-message");
  message.hidden = true;
  try {
    const result = await api("/auth/profile", {
      method: "PUT",
      body: {
        name: form.elements.name.value,
        bio: form.elements.bio.value,
        color: form.elements.color.value
      }
    });
    state.user = result.user;
    document.querySelector("#profile-display-name").textContent = result.user.name;
    document.querySelector("#profile-email").textContent = result.user.email;
    document.querySelector("#profile-bio").textContent = result.user.bio || "Add a short bio in Profile settings.";
    setAvatarContent(document.querySelector("#profile-avatar"), result.user);
    state.profilePosts = state.profilePosts.map(post => ({
      ...post,
      author: post.author.id === result.user.id
        ? { ...post.author, name: result.user.name, color: result.user.color, initials: result.user.initials }
        : post.author
    }));
    state.posts = state.posts.map(post => ({
      ...post,
      author: post.author.id === result.user.id
        ? { ...post.author, name: result.user.name, color: result.user.color, initials: result.user.initials }
        : post.author
    }));
    renderHeader();
    renderComposer();
    renderFeed();
    message.textContent = "Profile settings saved.";
    message.hidden = false;
  } catch (error) {
    message.textContent = error.message;
    message.hidden = false;
  }
});
avatarUploadInput.addEventListener("change", updateAvatarPreview);
document.querySelector("#avatar-settings-form").addEventListener("submit", async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const message = document.querySelector("#avatar-settings-message");
  const button = document.querySelector("#avatar-upload-button");
  const file = avatarUploadInput.files?.[0];
  if (!file) {
    message.textContent = "Choose a profile picture to upload.";
    message.classList.add("error");
    message.hidden = false;
    return;
  }

  button.disabled = true;
  button.textContent = "Uploading…";
  message.hidden = true;
  message.classList.remove("error");
  try {
    const uploadedMedia = await uploadMedia(file, "avatar");
    const body = state.blobUploadsEnabled
      ? { media: uploadedMedia }
      : (() => {
        const formData = new FormData();
        formData.set("avatar", file, file.name);
        return formData;
      })();
    const result = await api("/auth/profile/avatar", { method: "PUT", body });
    state.user = result.user;
    updateAvatarReferences(result.user);
    form.reset();
    updateAvatarPreview();
    message.textContent = "Profile picture updated.";
    message.hidden = false;
  } catch (error) {
    message.textContent = error.message;
    message.classList.add("error");
    message.hidden = false;
    if (error instanceof ApiError && error.status === 401) openAuth();
  } finally {
    button.disabled = false;
    button.textContent = "Upload profile picture";
  }
});
document.querySelector("#app-settings-form").addEventListener("submit", async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const message = document.querySelector("#app-settings-message");
  message.hidden = true;
  try {
    const result = await api("/auth/settings", {
      method: "PUT",
      body: {
        theme: form.elements.theme.value,
        liveUpdates: form.elements.liveUpdates.checked
      }
    });
    state.user = result.user;
    applyTheme(result.user.theme);
    renderHeader();
    connectLiveFeed();
    message.textContent = "App settings saved to your account.";
    message.hidden = false;
  } catch (error) {
    message.textContent = error.message;
    message.hidden = false;
  }
});
document.querySelector("#password-settings-form").addEventListener("submit", async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const message = document.querySelector("#password-settings-message");
  message.hidden = true;
  try {
    await api("/auth/password", {
      method: "PUT",
      body: {
        currentPassword: form.elements.currentPassword.value,
        newPassword: form.elements.newPassword.value
      }
    });
    form.reset();
    message.textContent = "Password updated. Your account is still signed in.";
    message.hidden = false;
  } catch (error) {
    message.textContent = error.message;
    message.hidden = false;
  }
});

document.querySelector("#today-label").textContent = new Intl.DateTimeFormat("en", {
  weekday: "long",
  month: "long",
  day: "numeric"
}).format(new Date());
renderHeader();
renderComposer();
renderFeed();
renderFeatureDemo();
renderStories();
setAuthMode("login");

const appDomObserver = new MutationObserver(records => {
  const record = records.find(mutation => !featureDemo.contains(mutation.target));
  if (record) recordFeatureApplicationUpdate(record.target);
});
appDomObserver.observe(document.body, {
  attributes: true,
  characterData: true,
  childList: true,
  subtree: true
});
document.addEventListener("input", event => recordFeatureApplicationUpdate(event.target), true);
document.addEventListener("change", event => recordFeatureApplicationUpdate(event.target), true);

try {
  const [config, session] = await Promise.all([api("/config"), api("/auth/me")]);
  state.demoAccountAvailable = config.demoAccountAvailable;
  state.blobUploadsEnabled = config.blobUploadsEnabled;
  setAuthMode(state.authMode);
  state.user = session.user;
  applyTheme(session.user?.theme ?? "system");
  renderHeader();
  renderComposer();
  renderStories();
  await Promise.all([setActiveView(window.location.hash.slice(1)), loadStories()]);
  connectLiveFeed();
} catch (error) {
  showToast(error.message);
}
