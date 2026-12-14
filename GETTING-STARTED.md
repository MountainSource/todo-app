# Getting started: your own to-do list

This guide is for someone setting up their own copy of the app for the first time. You don't need any technical knowledge. It takes about 15 minutes, and you only do it once.

**How it works, in one minute.** The app is a web page. Your tasks are saved in a small private file on GitHub, which is a free website for storing files. Nobody else can see that file, and the app on your phone or computer reads and saves it for you. You never have to touch the file yourself after today.

You will end up with:

- a GitHub account (free)
- a private folder on GitHub called `todo-data` holding your list
- a "token", which is a long password that lets the app (and only the app) save to that folder

A few GitHub words, in plain English: a **repository** (or "repo") is just a folder. A **commit** is just a save. **Private** means only you can see it.

---

## Part 1: Make a GitHub account

1. Go to **github.com** and click **Sign up**.
2. Enter your email, choose a password and a username. Your username is a short name with no spaces (for example `sam-smith`). **Write your username down**, because the app asks for it later.
3. GitHub emails you a code. Type it in to confirm your email.
4. Choose the **Free** plan when asked. Free is all you need.

## Part 2: Make your private folder

1. Once you're signed in, click the **+** in the top right corner, then **New repository**.
2. In **Repository name**, type exactly: `todo-data`
3. Choose **Private**. This is important: it keeps your list to yourself.
4. Tick the box **Add a README file**.
5. Click the green **Create repository** button.

## Part 3: Add your list file

1. You're now looking at your new `todo-data` folder. Click **Add file**, then **Create new file**.
2. In the box at the top for the name, type exactly: `todo.json`
3. Click in the big empty text area and paste in everything in the grey box below. (Click the copy button in the top right of the box, or select it all and copy.)
4. Click the green **Commit changes...** button at the top right, then **Commit changes** again in the box that appears.

```json
{
  "items": [],
  "routines": [],
  "routineLog": {},
  "projects": {},
  "settings": {
    "types": [
      {
        "name": "Home",
        "color": "#d1541f"
      },
      {
        "name": "Work",
        "color": "#2f6fdb"
      },
      {
        "name": "Family",
        "color": "#d6457a"
      },
      {
        "name": "Health",
        "color": "#1d8a5a"
      },
      {
        "name": "Errands",
        "color": "#0e8a8a"
      },
      {
        "name": "Shopping",
        "color": "#8a6d1d",
        "low": true
      },
      {
        "name": "Someday",
        "color": "#7a4fd6",
        "low": true
      },
      {
        "name": "Other",
        "color": "#6b7482"
      }
    ],
    "defaultType": "Other",
    "importanceGuide": {
      "test": "High if something important breaks, a real deadline or a promise to someone is at risk, or someone is relying on you today. Otherwise: would anyone notice if it slipped a month? No means Low. Yes means Normal.",
      "high": "A real deadline with consequences (a bill, a booking, an appointment), a promise to someone that you cannot miss, or something that is holding up other people or other jobs until you do it.",
      "normal": "The everyday things that need doing: regular chores, errands, admin and follow-ups. They matter, but a day or two either way will not hurt.",
      "low": "Nobody would notice if it slipped a month: nice-to-haves, tidy-ups, ideas, and most things you would like to buy or try someday."
    }
  }
}
```

This gives you an empty list with a starter set of task types (Home, Work, Family and so on). You can change all of these inside the app later.

## Part 4: Make your token

The token lets the app save to your `todo-data` folder, and nothing else on your account.

1. Click your **profile picture** (top right), then **Settings**.
2. Scroll to the bottom of the left-hand menu and click **Developer settings**.
3. Click **Personal access tokens**, then **Fine-grained tokens**.
4. Click **Generate new token**. GitHub may ask for your password or a code again.
5. Fill in the form:
   - **Token name:** `todo app`
   - **Expiration:** choose **1 year**. **Write down the date it expires.** The app also warns you two weeks before.
   - **Repository access:** choose **Only select repositories**, then pick **todo-data**.
   - **Permissions:** click **Repository permissions** to open the list, find **Contents**, and change it to **Read and write**. Leave everything else alone.
6. Click **Generate token**, then **Generate token** again to confirm.
7. The next page shows your token, a long code starting with `github_pat_`. **Copy it now.** GitHub only shows it once.

**Keep it safe.** Paste it into a password manager or a private note you can find later. Don't send it to anyone or put it anywhere public. If you ever lose it, don't worry: you can make a new one by repeating this part.

## Part 5: Connect the app

1. Open the app: **https://mountainsource.github.io/todo-app/**
2. A box called **Connect to GitHub** appears. Fill it in:
   - **GitHub username:** the one from Part 1
   - **Data repo name:** `todo-data` (it's already filled in)
   - **Access token:** paste the token from Part 4
   - **Token expires on:** pick the date from Part 4. It's optional, but it lets the app remind you in time.
3. Click **Connect**. You should see your empty list and a green **Synced** label at the top right.

Do Part 5 again on each phone or computer you want to use. The same token works on all of them.

**Put it on your phone's home screen like an app:**

- **iPhone:** open the link in Safari, tap the Share button, then **Add to Home Screen**.
- **Android:** open the link in Chrome, tap the three dots, then **Install app** (or **Add to Home screen**).

## Part 6: Make it yours

Tap the **Settings** tab. There you can:

- switch between **Light** and **Dark** mode, or have it match your device
- pick a different accent colour
- add, rename, recolour, reorder and remove **task types**
- tick **Starts Low** for types that rarely have a deadline (like Shopping), so new tasks of that type start with low importance
- write your own **importance guide**: what High, Normal and Low mean to you

Light/Dark mode and accent colour are remembered **per device**. Task types and the importance guide are saved with your list, so they appear on every device.

---

## If something goes wrong

- **"Sync problem" or a red label.** Your token has probably expired, or you typed it wrongly. Make a new one (Part 4), then tap the Sync label at the top right, choose **Change connection** and paste the new token. Your tasks are safe on GitHub meanwhile.
- **"Not found (404)".** Check that the username is spelled exactly right and the repo is called `todo-data`. Also check that the token was set to **Only select repositories: todo-data**, and that `todo.json` exists in the folder.
- **I deleted or changed something by mistake.** Tap **History** at the top. Every save is kept, and you can go back to an earlier version.
- **No internet.** The app still works. It saves your changes when you're back online.

Your list is stored only in your own private `todo-data` folder. Nobody else can see it, including whoever shared the app with you.
