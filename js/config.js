// Fill these in from Supabase: Project Settings -> API.
// The "anon public" key is meant to be public; your photos are protected by
// the login and the rules in supabase/schema.sql, not by hiding this key.
// Never put the "service_role" key here.
//
// Leave both empty to run a demo that saves only in this browser.
export const SUPABASE_URL = 'https://ubiwmzvewatckwucleew.supabase.co';
export const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InViaXdtenZld2F0Y2t3dWNsZWV3Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTU5MjUzNTIsImV4cCI6MjExMTUwMTM1Mn0.MkH5pFXy5ireDc0WL8lTcx5MsZmRJiH9FunRY-ZwMG8';

export const BOARD_TITLE = 'Our Pinboard';

// Everyone signs in to one shared group login with the board password.
// The password itself is NOT stored here: it is set on this user in Supabase
// (see README). What friends type is added after PASSWORD_PREFIX, because
// Supabase needs passwords of at least 6 characters.
export const GROUP_EMAIL = 'pinboard-group@example.com';
export const PASSWORD_PREFIX = 'pinboard-';
export const PASSWORD_IS_NUMBER = true;   // show the number pad on phones
